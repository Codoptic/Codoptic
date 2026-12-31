import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@/lib/agent/providers';

// Two long tasks in one conversation: each is kept in full in the file the summary names, and the second one's middle is
// reachable there after shortenings, while the first task is not carried twice.

const mock = vi.hoisted(() => ({ requests: [] as string[], planned: 0, reads: 0, counter: 0 }));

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
const longTask = (head: string, middle: string, tail: string) =>
  ((head + FILL.repeat(3_000)).slice(0, 36_000) + middle + FILL.repeat(3_000)).slice(0, 45_000 - tail.length) + tail;
const FIRST = longTask('HEAD-ONE-1111: Migrate the config loader. ', ' MIDDLE-ONE-2222 ', ' TAIL-ONE-3333.');
const SECOND = longTask('HEAD-TWO-4444: Rewrite the billing export. ', ' MIDDLE-TWO-5555 ', ' TAIL-TWO-6666.');
const SUFFIX = "\n\n(This is the person's newest message, and it is the work to do now.)";
const CONSTITUTION = 'Repository rule: keep changes small and say what you checked.';

let root: string;

beforeAll(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-two-tasks-'));
  process.env.CODOPTIC_STATE_DIR = path.join(root, 'state');
  process.env.CODE_SPACE_COMPACT_TOKENS = '8000';
  await mkdir(path.join(root, 'src'), { recursive: true });
  for (let i = 1; i <= 200; i += 1) await writeFile(path.join(root, 'src', `f${i}.ts`), `export const v${i} = '${'x'.repeat(2_900)}';\n`, 'utf8');
});

afterAll(async () => {
  delete process.env.CODE_SPACE_COMPACT_TOKENS;
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
});

async function runTwoTasks(): Promise<{ firstCompactions: number; secondCompactions: number; last: string }> {
  const { CodeAgentLoop } = await import('../codeAgentLoop');
  const { ToolBudget } = await import('../toolBudget');
  const { createDefaultToolRegistry } = await import('../toolRegistry');
  const { PermissionManager } = await import('../permissionManager');
  const { TerminalRunner } = await import('../terminalRunner');
  const { alreadyRead } = await import('./alreadyRead');
  const events: string[] = [];
  const ctx = {
    root, runId: 'run-two-tasks', projectId: 'p', sessionId: 'sess-two-tasks', autonomy: 'auto_safe_tools',
    emit: () => {}, emitRuntime: async (type: string) => { events.push(type); },
    ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(),
    readFiles: alreadyRead(), artifacts: new Map(), checkpoints: [],
    registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
  } as never;
  const loop = new CodeAgentLoop();
  const counts: number[] = [];
  let last = '';
  for (const [index, task] of [FIRST, SECOND].entries()) {
    if (index === 0) loop.seed('You are a coding agent. Use tools.', task, task);
    else loop.appendUserMessage(task + SUFFIX);
    const before = events.filter((type) => type === 'context.compacted').length;
    mock.reads = 0;
    mock.planned = 60;
    mock.requests.length = 0;
    await loop.run(ctx, { session: { id: 'openai', model: 'test', apiKey: '' } as never, budget: new ToolBudget(1_000, 1_000), constitution: CONSTITUTION, task, requireCompletionCall: false } as never);
    counts.push(events.filter((type) => type === 'context.compacted').length - before);
    last = mock.requests.at(-1) ?? last;
  }
  return { firstCompactions: counts[0]!, secondCompactions: counts[1]!, last };
}

let outcomePromise: ReturnType<typeof runTwoTasks> | undefined;
const outcome = () => (outcomePromise ??= runTwoTasks());

describe('two long tasks in one conversation', () => {
  it('shortens each task at least twice', async () => {
    const { firstCompactions, secondCompactions } = await outcome();
    expect(firstCompactions).toBeGreaterThanOrEqual(2);
    expect(secondCompactions).toBeGreaterThanOrEqual(2);
  }, 300_000);

  it('keeps the middle of the second task in view or in the file the request names, and that file holds it', async () => {
    const { last } = await outcome();
    const named = last.match(/\.agent\/person-messages\/[0-9a-f]+\.jsonl/);
    const inView = last.includes('MIDDLE-TWO-5555');
    let inFile = false;
    if (named) inFile = (await readFile(path.join(root, named[0]), 'utf8')).includes('MIDDLE-TWO-5555');
    expect(inView || inFile).toBe(true);
  }, 300_000);

  it('keeps the middle of the first task in the file too, and records both tasks once', async () => {
    const { last } = await outcome();
    const named = last.match(/\.agent\/person-messages\/[0-9a-f]+\.jsonl/);
    expect(named).not.toBeNull();
    const text = await readFile(path.join(root, named![0]), 'utf8');
    expect(text.split('MIDDLE-ONE-2222').length - 1).toBe(1);
    expect(text.split('MIDDLE-TWO-5555').length - 1).toBe(1);
  }, 300_000);
});
