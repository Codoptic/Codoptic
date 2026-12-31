import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@/lib/agent/providers';

// A long task and the first follow-up survive several shortenings of a long conversation. The whole task is kept in one file
// the summary names, so its middle is reachable; the task is not sent twice; the first follow-up stays in view.

const mock = vi.hoisted(() => ({
  requests: [] as string[],
  planned: 0,
  reads: 0,
  counter: 0,
}));

vi.mock('@/lib/agent/providers', () => ({
  chatTurnWithTools: vi.fn(),
  chatTurnWithToolsStream: async function* (_session: unknown, messages: ChatMessage[]) {
    mock.requests.push(JSON.stringify(messages));
    let turn;
    if (mock.reads < mock.planned) {
      mock.reads += 1;
      mock.counter += 1;
      turn = { text: '', toolCalls: [{ id: `r${mock.counter}`, name: 'read_file', input: { path: `src/f${mock.counter}.ts` } }], stopReason: 'tool_use' };
    } else {
      turn = { text: 'Done for this message.', toolCalls: [], stopReason: 'end_turn' };
    }
    if (turn.text) yield { type: 'text_delta', delta: turn.text };
    yield { type: 'final', turn };
  },
}));

const FILL = 'Requirement text. ';
const HEAD = 'HEAD-MARK-1111: Migrate the config loader. ';
const MIDDLE = ' MIDDLE-MARK-2222 ';
const TAIL = ' TAIL-MARK-3333.';
// About 45,000 characters, with the middle marker at about 36,000: past the head that a shortening keeps, before the tail.
const BRIEF = ((HEAD + FILL.repeat(3_000)).slice(0, 36_000) + MIDDLE + FILL.repeat(3_000)).slice(0, 45_000 - TAIL.length) + TAIL;
const FOLLOW = ['FU1-MARK-5521: Also tidy the comments.', 'FU2-MARK-6632: Also rename loadConfig.', 'FU3-MARK-7743: Stop touching the tests.'];
const SUFFIX = "\n\n(This is the person's newest message, and it is the work to do now.)";
const CONSTITUTION = 'Repository rule: keep changes small and say what you checked.';

let root: string;
let stateDir: string;

beforeAll(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-long-task-'));
  stateDir = path.join(root, 'state');
  process.env.CODOPTIC_STATE_DIR = stateDir;
  process.env.CODE_SPACE_COMPACT_TOKENS = '8000';
  await mkdir(path.join(root, 'src'), { recursive: true });
  for (let i = 1; i <= 200; i += 1) await writeFile(path.join(root, 'src', `f${i}.ts`), `export const v${i} = '${'x'.repeat(2_900)}';\n`, 'utf8');
});

afterAll(async () => {
  delete process.env.CODE_SPACE_COMPACT_TOKENS;
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
});

async function runConversation(): Promise<{ compactions: number; last: string; briefRun: string }> {
  const { CodeAgentLoop } = await import('../codeAgentLoop');
  const { ToolBudget } = await import('../toolBudget');
  const { createDefaultToolRegistry } = await import('../toolRegistry');
  const { PermissionManager } = await import('../permissionManager');
  const { TerminalRunner } = await import('../terminalRunner');
  const { alreadyRead } = await import('./alreadyRead');
  const events: string[] = [];
  const ctx = {
    root, runId: 'run-long-task', projectId: 'p', sessionId: 'sess-long-task', autonomy: 'auto_safe_tools',
    emit: () => {}, emitRuntime: async (type: string) => { events.push(type); },
    ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(),
    readFiles: alreadyRead(), artifacts: new Map(), checkpoints: [],
    registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
  } as never;
  const loop = new CodeAgentLoop();
  const turns = [BRIEF, ...FOLLOW];
  let last = '';
  let briefRun = '';
  for (let i = 0; i < turns.length; i += 1) {
    if (i === 0) loop.seed('You are a coding agent. Use tools.', turns[i]!, turns[i]!);
    else loop.appendUserMessage(turns[i]! + SUFFIX);
    mock.reads = 0;
    mock.planned = 30;
    mock.requests.length = 0;
    await loop.run(ctx, { session: { id: 'openai', model: 'test', apiKey: '' } as never, budget: new ToolBudget(1_000, 1_000), constitution: CONSTITUTION, task: i === 0 ? BRIEF : turns[i], requireCompletionCall: false } as never);
    last = mock.requests.at(-1) ?? last;
    if (i === 0) briefRun = last;
  }
  return { compactions: events.filter((type) => type === 'context.compacted').length, last, briefRun };
}

let outcomePromise: Promise<{ compactions: number; last: string; briefRun: string }> | undefined;
const outcome = () => (outcomePromise ??= runConversation());

describe('a long task after several shortenings', () => {
  it('runs through at least three shortenings', async () => {
    expect((await outcome()).compactions).toBeGreaterThanOrEqual(3);
  }, 300_000);

  it('keeps the middle of the task in view or in the file the request names, and that file holds it', async () => {
    const { last } = await outcome();
    const named = last.match(/\.agent\/person-messages\/[0-9a-f]+\.jsonl/);
    const inView = last.includes(MIDDLE.trim());
    let inFile = false;
    if (named) inFile = (await readFile(path.join(root, named[0]), 'utf8')).includes(MIDDLE.trim());
    expect(inView || inFile).toBe(true);
  }, 300_000);

  it('does not send the task twice: its tail appears at most once in the request of the run that carried it', async () => {
    const { briefRun } = await outcome();
    expect(briefRun.split(TAIL.trim()).length - 1).toBeLessThanOrEqual(1);
  }, 300_000);

  it('keeps the first follow-up in view after the brief was shortened', async () => {
    const { last } = await outcome();
    expect(last).toContain(FOLLOW[0]!.split(':')[0]!);
  }, 300_000);
});
