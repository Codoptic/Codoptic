import { mkdir, mkdtemp, rm, writeFile, access } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { AgentRuntime } from '../agentRuntime';
import { resetBackgroundJobs } from '../backgroundJobs';

// Whole runs through AgentRuntime with a scripted model: the harness's own checks, the small-edit skip and the "don't run" request.
vi.mock('@/lib/code-space/runtime/changeAsked', () => ({ changeJudge: () => ({ begin: () => {}, wanted: async () => true, answered: async () => false }) }));
vi.mock('@/lib/agent/providers', () => {
  const chatTurnWithTools = vi.fn();
  return {
    chatTurnWithTools,
    chatTurnWithToolsStream: async function* (...args: unknown[]) {
      yield { type: 'final', turn: await chatTurnWithTools(...args) };
    },
  };
});

const mockedTurn = vi.mocked(chatTurnWithTools);
const turn = (partial: Partial<AssistantTurn>): AssistantTurn => ({ text: '', toolCalls: [], stopReason: 'tool_use', ...partial });
const exists = (file: string) => access(file).then(() => true, () => false);
const lines = (count: number) => Array.from({ length: count }, (_, i) => `export const v${i} = ${i};`).join('\n') + '\n';

let dir: string;
let queue: AssistantTurn[] = [];
const saved = { threads: process.env.CODE_SPACE_SESSION_THREAD_DIR, state: process.env.CODOPTIC_STATE_DIR };

beforeEach(async () => {
  dir = await mkdtemp(path.join(process.cwd(), '.tmp-nochecks-'));
  process.env.CODE_SPACE_SESSION_THREAD_DIR = path.join(dir, 'threads');
  process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
  mockedTurn.mockReset();
  queue = [];
  // The independent check asks for its own answers (usage kind "check"): it is given a plain reply. The run's own turns come from the queue.
  mockedTurn.mockImplementation(async (...args: unknown[]) => {
    const options = args[3] as { usage?: { kind?: string } } | undefined;
    if (options?.usage?.kind === 'check') return turn({ text: 'Nothing to check.' });
    return queue.shift() ?? turn({ text: 'Done.' });
  });
  resetBackgroundJobs();
});

afterEach(async () => {
  for (const [name, value] of [['CODE_SPACE_SESSION_THREAD_DIR', saved.threads], ['CODOPTIC_STATE_DIR', saved.state]] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  resetBackgroundJobs();
  await rm(dir, { recursive: true, force: true });
});

/** A project whose only check is a script that leaves a marker file and prints a passing summary. */
async function project(): Promise<string> {
  const root = path.join(dir, 'project');
  await mkdir(root);
  await writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'p', scripts: { test: 'node ran.js' } }));
  await writeFile(path.join(root, 'ran.js'), "require('fs').writeFileSync('ran.txt', 'x');\nconsole.log('Tests  1 passed (1)');\n");
  return root;
}

const completion = (summary: string) => turn({ toolCalls: [{ id: `done-${Math.random()}`, name: 'attempt_completion', input: { summary } }] });
const create = (file: string, content: string) => turn({ toolCalls: [{ id: `c-${file}`, name: 'create_files', input: { files: [{ path: file, content, reason: 'test' }] } }] });

async function run(root: string, messages: string[]) {
  const events: Array<{ type: string; payload?: Record<string, unknown> }> = [];
  const emit = (event: { type: string; [key: string]: unknown }) => {
    if (event.type === 'structured_event') events.push((event as unknown as { event: { type: string; payload?: Record<string, unknown> } }).event);
    else events.push({ type: event.type, payload: event as Record<string, unknown> });
  };
  await new AgentRuntime().run(
    {
      sessionId: `s-${Math.random()}`, projectRoot: root, projectName: 'p', messages: messages.map((content) => ({ role: 'user' as const, content })),
      mode: 'code', model: 'test', providerId: 'openai', apiKey: 'sk-test-not-real', openTabs: [], autonomy: 'full_access_local', attachments: [],
    },
    emit as never,
    undefined,
  );
  const done = events.find((event) => event.type === 'agent_done');
  return { events, summary: String(done?.payload?.summary ?? ''), verdict: events.find((event) => event.type === 'supervisor_verdict')?.payload?.status };
}

describe('a run where the person asked for no checks', () => {
  it('runs no check, says so, and never ends as verified', async () => {
    const root = await project();
    queue = [create('a.js', lines(2)), completion('Added a.js.')];
    const result = await run(root, ["Don't run anything."]);
    expect(await exists(path.join(root, 'ran.txt'))).toBe(false);
    expect(result.events.some((event) => event.type === 'validation.started')).toBe(false);
    expect(result.summary).toContain('Nothing was run, because you asked for no checks. The change is not verified.');
    expect(result.verdict).toBe('needs_review');
  });

  // A real run of 1 January 2027: the checks were skipped as asked, and then the agent was sent to run one, so it ran npm test and edited the tests.
  it('never tells the agent to run one either', async () => {
    const root = await project();
    await writeFile(path.join(root, 'price.js'), 'export const format = (cents) => `$${cents / 100}`;\n');
    queue = [
      turn({ toolCalls: [{ id: 'read', name: 'read_file', input: { path: 'price.js' } }] }),
      turn({ toolCalls: [{ id: 'declare', name: 'declare_work', input: { kind: 'feature', requirements: ['format shows two decimals'] } }] }),
      turn({ toolCalls: [{ id: 'edit', name: 'edit_file', input: { edits: [{ path: 'price.js', search: 'cents / 100', replace: '(cents / 100).toFixed(2)', reason: 'two decimals' }] } }] }),
      turn({ toolCalls: [{ id: 'done', name: 'attempt_completion', input: { summary: 'format shows two decimals.', success: true, completedOriginalRequest: true } }] }),
    ];
    const result = await run(root, ["In price.js, make format show two decimals. Don't run anything, just make the edit."]);
    expect(result.events.some((event) => event.type === 'review.started' && event.payload?.nudge === 'no-check')).toBe(false);
    expect(result.events.filter((event) => event.type === 'completion.sent_back').map((event) => event.payload?.reason)).toEqual([]);
    // The four scripted turns and no more: nothing sent the agent back.
    const own = mockedTurn.mock.calls.filter((args) => (args[3] as { usage?: { kind?: string } } | undefined)?.usage?.kind !== 'check');
    expect(JSON.stringify(own.at(-1)?.[1])).not.toMatch(/Run one targeted check now|run the check that proves it/);
    expect(queue).toHaveLength(0);
    expect(result.summary).toContain('Nothing was run, because you asked for no checks.');
    expect(result.verdict).toBe('needs_review');
  });

  it('says Codoptic ran no checks when the agent ran a command itself', async () => {
    const root = await project();
    queue = [create('a.js', lines(2)), turn({ toolCalls: [{ id: 'cmd', name: 'run_command', input: { command: 'echo hi', description: 'Say hi' } }] }), completion('Added a.js.')];
    const result = await run(root, ["Don't run anything."]);
    expect(result.summary).toContain('Codoptic ran no checks, because you asked for none. The change is not verified.');
    expect(result.summary).not.toContain('Nothing was run');
    expect(result.verdict).toBe('needs_review');
  });

  it('runs the checks again on the next message when the instruction was for this time only', async () => {
    const root = await project();
    queue = [create('a.js', lines(2)), completion('Added a.js.'), completion('Added a.js.'), completion('Added a.js.')];
    const result = await run(root, ["Don't run the tests this time.", 'Fix the typo in a.js.']);
    expect(await exists(path.join(root, 'ran.txt'))).toBe(true);
    expect(result.summary).not.toContain('Nothing was run');
  });
});

describe('the small-edit skip', () => {
  it('skips the second check on a two-line edit whose project tests passed, and the record says why', async () => {
    const root = await project();
    queue = [create('a.js', lines(2)), completion('Added a.js.'), completion('Added a.js.'), completion('Added a.js.')];
    const result = await run(root, ['Fix the typo in a.js.']);
    expect(await exists(path.join(root, 'ran.txt'))).toBe(true);
    const record = result.events.find((event) => event.type === 'review.completed' && event.payload?.critic === 'independent-tests' && event.payload?.skipped === true);
    expect(String(record?.payload?.reason)).toBe("Skipped: 2 changed lines, and the project's tests passed after the last edit.");
    expect(result.events.some((event) => event.type === 'review.started' && event.payload?.critic === 'independent-tests')).toBe(false);
  });

  it('does not skip a 25-line edit: the independent check runs', async () => {
    const root = await project();
    queue = [create('a.js', lines(25)), completion('Added a.js.'), completion('Added a.js.'), completion('Added a.js.')];
    const result = await run(root, ['Add the module a.js.']);
    expect(await exists(path.join(root, 'ran.txt'))).toBe(true);
    expect(result.events.some((event) => event.type === 'review.completed' && event.payload?.critic === 'independent-tests' && event.payload?.skipped === true)).toBe(false);
    expect(result.events.some((event) => event.type === 'review.started' && event.payload?.critic === 'independent-tests')).toBe(true);
  });
});
