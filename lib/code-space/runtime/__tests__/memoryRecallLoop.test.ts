import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { AgentRuntime } from '../agentRuntime';
import { resetBackgroundJobs } from '../backgroundJobs';

// Round six W2.5 through a scripted model: the same error twice brings the matching memory once, at the start of a later turn, and never twice.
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
// The note a background lookup adds (not the first prompt's memory block, which the first turn already carries).
const MARK = 'Memory that matches what the run is doing now';

let dir: string;
let queue: AssistantTurn[] = [];
/** What each scripted turn was sent, copied at the time: the thread array keeps changing after the call. */
let snaps: string[] = [];
const saved = { threads: process.env.CODE_SPACE_SESSION_THREAD_DIR, state: process.env.CODOPTIC_STATE_DIR };

beforeEach(async () => {
  dir = await mkdtemp(path.join(process.cwd(), '.tmp-recall-loop-'));
  process.env.CODE_SPACE_SESSION_THREAD_DIR = path.join(dir, 'threads');
  process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
  mockedTurn.mockReset();
  queue = [];
  snaps = [];
  mockedTurn.mockImplementation(async (...args: unknown[]) => {
    const options = args[3] as { usage?: { kind?: string } } | undefined;
    if (options?.usage?.kind === 'check') return turn({ text: 'Nothing to check.' });
    snaps.push(JSON.stringify(args[1]));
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

const read = (file: string, id: string) => turn({ toolCalls: [{ id, name: 'read_file', input: { path: file } }] });
const completion = (summary: string) => turn({ toolCalls: [{ id: `done-${Math.random()}`, name: 'attempt_completion', input: { summary } }] });

describe('a repeated error brings the matching memory back into the run', () => {
  it('adds the billing memory once, at a later turn, after the same error came back a second time', async () => {
    const root = path.join(dir, 'project');
    await mkdir(path.join(root, 'memories'), { recursive: true });
    await writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'p' }));
    await writeFile(path.join(root, 'memories', 'billing-rounding.md'), '# Billing rounding\nInvoices in lib/billing round each line with roundToCents before totals.\n');
    queue = [
      read('lib/billing/missing.ts', 'r1'),
      read('lib/billing/missing.ts', 'r2'),
      read('README.md', 'r3'),
      read('package.json', 'r4'),
      read('package.json', 'r5'),
      completion('Read the files.'),
    ];
    const emit = () => {};
    await new AgentRuntime().run(
      {
        sessionId: `s-${Math.random()}`, projectRoot: root, projectName: 'p', messages: [{ role: 'user' as const, content: 'Check the repository layout.' }],
        mode: 'code', model: 'test', providerId: 'openai', apiKey: 'sk-test-not-real', openTabs: [], autonomy: 'full_access_local', attachments: [],
      },
      emit as never,
      undefined,
    );
    const sent = snaps;
    // Turn 1 and turn 2 ran before the repeat was seen; the note is not in any thread before the second error.
    const firstWithNote = sent.findIndex((text) => text.includes(MARK));
    expect(firstWithNote).toBeGreaterThanOrEqual(2);
    // Once in the thread, and never a second copy in any later turn.
    expect(sent.filter((text) => text.includes(MARK)).length).toBe(sent.length - firstWithNote);
    expect(sent.at(-1)!.split(MARK).length - 1).toBe(1);
    expect(sent.at(-1)!).toContain('--- MEMORY memories/billing-rounding.md');
  });
});
