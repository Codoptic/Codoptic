import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn, ProviderSession } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { persistRetainedHelper, retainedFileOf, type SavedRetainedHelper } from '../helperRetain';
import { claimsIn } from '../fileClaims';
import { SubagentRunner } from '../subagentRunner';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import type { CodeAgentContext, LedgerEntry } from '../toolExecutor';
import { alreadyRead } from './alreadyRead';

vi.mock('@/lib/agent/providers', () => {
  const chatTurnWithTools = vi.fn();
  return {
    chatTurnWithTools,
    chatTurnWithToolsStream: async function* (...args: unknown[]) {
      const turn = await chatTurnWithTools(...args);
      if (turn.text) yield { type: 'text_delta', delta: turn.text };
      yield { type: 'final', turn };
    },
  };
});

const mocked = vi.mocked(chatTurnWithTools);
const SESSION: ProviderSession = { id: 'openai', model: 'test', apiKey: '' };
let seq = 0;
const finish = (summary: string): AssistantTurn => {
  seq += 1;
  return { text: '', stopReason: 'end_turn', toolCalls: [{ id: `done${seq}`, name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary } }] };
};
const gate = () => {
  let open!: (turn: AssistantTurn) => void;
  const promise = new Promise<AssistantTurn>((resolve) => {
    open = resolve;
  });
  return { promise, open };
};
const settle = (ms = 80) => new Promise((resolve) => setTimeout(resolve, ms));

type Ev = { type: string; payload: unknown };
let events: Ev[];
let dir: string;
let runners: SubagentRunner[] = [];
const kept = process.env.CODOPTIC_STATE_DIR;

beforeEach(async () => {
  dir = await mkdtemp(path.join(process.cwd(), '.tmp-helper-durable-'));
  process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
  events = [];
  runners = [];
  mocked.mockReset();
  mocked.mockImplementation(async () => finish('default done'));
});
afterEach(async () => {
  for (const runner of runners) runner.dispose();
  if (kept === undefined) delete process.env.CODOPTIC_STATE_DIR; else process.env.CODOPTIC_STATE_DIR = kept;
  // A background save may still be writing its last copy: retry the removal rather than fail the test.
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

function runner(runId = 'run-d', options: { loadEvents?: boolean; resuming?: boolean } = {}): SubagentRunner {
  const ctx = {
    root: dir, runId, projectId: 'p', sessionId: 'durable', autonomy: 'auto_safe_tools',
    emit: () => {}, emitRuntime: async (type: string, payload: unknown) => {
      events.push({ type, payload });
    }, ledger: new Map<string, LedgerEntry>(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(),
    readFiles: alreadyRead(), artifacts: new Map(), checkpoints: [], registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
  } as unknown as CodeAgentContext;
  const made = new SubagentRunner(ctx, SESSION, 'demo', { ...(options.loadEvents ? { loadEvents: async () => [...events] } : {}), resuming: options.resuming });
  runners.push(made);
  return made;
}
const startedIds = (): string[] => events.filter((e) => e.type === 'subagent.started').map((e) => (e.payload as { helperId: string }).helperId);

// Audit 1: a queued helper is announced at once, so its id is never handed out again after a restart.
it('announces a queued helper at once, so a restart does not reuse its id', async () => {
  const g = gate();
  mocked.mockImplementationOnce(() => g.promise);
  const first = runner();
  await first.spawn({ role: 'implementer', task: 'write a', ownedFiles: ['a.ts'], background: true });
  const second = await first.spawn({ role: 'implementer', task: 'write a too', ownedFiles: ['a.ts'], background: true });
  expect(second.helperId).toBe('h2');
  expect(events.some((e) => e.type === 'subagent.queued' && (e.payload as { helperId?: string }).helperId === 'h2')).toBe(true);
  const restarted = runner('run-d', { loadEvents: true });
  await restarted.ready();
  expect((await restarted.spawn({ role: 'explorer', task: 'new', background: true })).helperId).toBe('h3');
  g.open(finish('a done'));
  await first.wait(undefined, { mode: 'all', timeoutMs: 5000 });
});

// Audit 2: more than 40 owned files are all claimed and listed, never silently cut.
it('claims and lists every owned file, past forty', async () => {
  const g = gate();
  mocked.mockImplementationOnce(() => g.promise);
  const files = Array.from({ length: 45 }, (_, i) => `src/f${i}.ts`);
  const made = runner();
  await made.spawn({ role: 'implementer', task: 'write them', ownedFiles: files, background: true });
  expect(claimsIn(dir)).toHaveLength(45);
  g.open(finish('done'));
  await made.wait(undefined, { mode: 'all', timeoutMs: 5000 });
});

// Audit 3: a foreground writer and a background writer on one file, with the path written two ways, take turns.
it('treats a path written with a doubled slash as the same file', async () => {
  const g = gate();
  mocked.mockImplementationOnce(() => g.promise);
  const made = runner();
  await made.spawn({ role: 'implementer', task: 'bg', ownedFiles: ['src/a.ts'], background: true });
  const fg = made.spawn({ role: 'implementer', task: 'fg', ownedFiles: ['src//a.ts'] });
  await settle();
  expect(startedIds()).toEqual(['h1']);
  g.open(finish('bg done'));
  await fg;
  await made.wait(undefined, { mode: 'all', timeoutMs: 5000 });
});

// Audit 4: a model call that fails for good still completes, so a restart reads it as failed, not cut off.
it('announces completion when the model call fails for good', async () => {
  mocked.mockRejectedValueOnce(new Error('invalid request: bad model'));
  const made = runner();
  await made.spawn({ role: 'explorer', task: 'look', background: true });
  await made.wait(['h1'], { mode: 'all', timeoutMs: 5000 });
  expect(events.find((e) => e.type === 'subagent.completed')?.payload).toMatchObject({ helperId: 'h1', state: 'failed' });
  const restarted = runner('run-d', { loadEvents: true });
  await restarted.ready();
  expect(restarted.views()[0]!.state).toBe('failed');
});

// Audit 5: a message that arrives as a helper ends is not lost: the lead is told.
it('tells the lead when a message arrives after the helper has ended', async () => {
  const g = gate();
  mocked.mockImplementationOnce(() => g.promise);
  const made = runner();
  await made.spawn({ role: 'explorer', task: 'look', background: true });
  await settle();
  expect(made.message('h1', 'also check b.ts')).toMatchObject({ ok: true });
  g.open(finish('done without b'));
  const waited = await made.wait(['h1'], { mode: 'all', timeoutMs: 5000 });
  // The lead learns of it in the wait's own result, with the text and a way to send it again.
  expect(waited.text).toContain('also check b.ts');
  expect(waited.text).toContain('arrived after it had ended');
});

describe('checkpoint and resume', () => {
  it('saves a running helper after each turn, then marks it ended', async () => {
    const g = gate();
    mocked.mockImplementationOnce(async () => ({ text: '', stopReason: 'tool_use', toolCalls: [{ id: 't1', name: 'list_files', input: { path: '.' } }] }));
    mocked.mockImplementationOnce(() => g.promise);
    const made = runner();
    await made.spawn({ role: 'explorer', task: 'map the folder', background: true });
    const file = retainedFileOf('session:durable', 'h1');
    let saved: SavedRetainedHelper | undefined;
    for (let i = 0; i < 40 && !saved; i += 1) {
      await settle(25);
      try {
        saved = JSON.parse(await readFile(file, 'utf8')) as SavedRetainedHelper;
      } catch {
        saved = undefined;
      }
    }
    expect(saved).toMatchObject({ status: 'running', id: 'h1', role: 'explorer', task: 'map the folder', turns: 1 });
    expect(saved!.thread.length).toBeGreaterThan(0);
    g.open(finish('mapped'));
    await made.wait(['h1'], { mode: 'all', timeoutMs: 5000 });
    const ended = JSON.parse(await readFile(file, 'utf8')) as SavedRetainedHelper;
    expect(ended.status).not.toBe('running');
  });

  it('carries an interrupted helper on after a restart and says what was in flight', async () => {
    const thread = [
      { role: 'user' as const, content: 'Subtask: change a' },
      { role: 'assistant' as const, content: 'I will edit a.', toolCalls: [{ id: 'c1', name: 'edit_file', input: { path: 'a.ts' } }] },
    ];
    persistRetainedHelper('session:durable', {
      id: 'h1', runId: 'run-old', role: 'implementer', owner: 'main', readOnly: false, ownedFiles: ['a.ts'], toolNames: ['edit_file', 'attempt_completion'],
      root: dir, autonomy: 'auto_safe_tools', model: 'test', readFiles: [], readHashes: [], thread, status: 'running', task: 'change a', turns: 1,
    });
    mocked.mockImplementation(async (_s, messages) => {
      const text = JSON.stringify(messages);
      return finish(text.includes('no recorded result') && text.includes('edit_file a.ts') ? 'checked a.ts first' : 'repeated blindly');
    });
    const restarted = runner('run-new', { resuming: true });
    await settle(150);
    expect(mocked).toHaveBeenCalled();
    expect(restarted.views().find((v) => v.id === 'h1')?.state).toBe('done');
    const notes = restarted.takeNotes();
    expect(notes).toContain('Resumed');
    expect(notes).toContain('h1');
    expect(notes).toContain('checked a.ts first');
    expect(notes.match(/Resumed/g)).toHaveLength(1);
  });

  it('reports a helper that cannot be carried on, with its folder', async () => {
    persistRetainedHelper('session:durable', {
      id: 'h1', runId: 'run-old', role: 'implementer', owner: 'main', readOnly: false, ownedFiles: ['a.ts'], toolNames: ['edit_file'],
      root: dir, autonomy: 'auto_safe_tools', model: 'test', readFiles: [], readHashes: [], thread: [{ role: 'assistant', content: 'Half way through a.ts.' }],
      status: 'running', task: 'change a', turns: 1, isolation: { id: 'helper-wt', path: path.join(dir, 'wt-h1') },
    });
    const restarted = runner('run-new', { resuming: true });
    await settle(100);
    expect(mocked).not.toHaveBeenCalled();
    const notes = restarted.takeNotes();
    expect(notes).toContain(path.join(dir, 'wt-h1'));
    expect(notes).toContain('Half way through a.ts.');
  });
});
