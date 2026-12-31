import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AssistantTurn, ProviderSession } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { persistRetainedHelper, type SavedRetainedHelper } from '../helperRetain';
import { SubagentRunner } from '../subagentRunner';
import { addWorktree } from '../worktreeManager';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import type { CodeAgentContext } from '../toolExecutor';
import { alreadyRead } from './alreadyRead';

/** How many pieces of thinking the fake model gives, 50 ms apart, before it answers. */
const thinks = vi.hoisted(() => ({ steps: 0 }));

vi.mock('@/lib/agent/providers', () => {
  const chatTurnWithTools = vi.fn();
  return {
    chatTurnWithTools,
    chatTurnWithToolsStream: async function* (...args: unknown[]) {
      for (let i = 0; i < thinks.steps; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        yield { type: 'reasoning_delta', delta: 'still thinking ' };
      }
      yield { type: 'final', turn: await chatTurnWithTools(...args) };
    },
  };
});

const mocked = vi.mocked(chatTurnWithTools);
const SESSION: ProviderSession = { id: 'openai', model: 'test', apiKey: '' };
let seq = 0;
// Each test's runner gets its own run id: process-wide state is keyed by run, so a helper of one test cannot leak into the next.
let runSeq = 0;
const finish = (summary: string): AssistantTurn => {
  seq += 1;
  return { text: '', stopReason: 'end_turn', toolCalls: [{ id: `d${seq}`, name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary } }] };
};
const hang = () => new Promise<AssistantTurn>(() => undefined);
const settle = (ms = 80) => new Promise((resolve) => setTimeout(resolve, ms));

let dir: string;
let runners: SubagentRunner[] = [];
const kept = process.env.CODOPTIC_STATE_DIR;
const SESSION_HOME = 'session:recover';

beforeEach(async () => {
  dir = await mkdtemp(path.join(process.cwd(), '.tmp-helper-recover-'));
  process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
  runners = [];
  seq = 0;
  mocked.mockReset();
  thinks.steps = 0;
  mocked.mockImplementation(async () => finish('default done'));
});
afterEach(async () => {
  for (const runner of runners) runner.dispose();
  if (kept === undefined) delete process.env.CODOPTIC_STATE_DIR; else process.env.CODOPTIC_STATE_DIR = kept;
  // A background save may still be writing its last copy: retry the removal rather than fail the test.
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

function runner(options: { resuming?: boolean; stallAfterMs?: number; root?: string } = {}): SubagentRunner {
  const ctx = {
    root: options.root ?? dir, runId: `run-new-${(runSeq += 1)}`, projectId: 'p', sessionId: 'recover', autonomy: 'auto_safe_tools',
    emit: () => {}, emitRuntime: async () => {}, ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(),
    readFiles: alreadyRead(), artifacts: new Map(), checkpoints: [], registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
  } as unknown as CodeAgentContext;
  const made = new SubagentRunner(ctx, SESSION, 'demo', { resuming: options.resuming, stallAfterMs: options.stallAfterMs });
  runners.push(made);
  return made;
}

function saveCut(over: Partial<SavedRetainedHelper> = {}): void {
  persistRetainedHelper(SESSION_HOME, {
    id: 'h1', runId: 'run-old', role: 'implementer', owner: 'main', readOnly: false, ownedFiles: ['a.ts'], toolNames: ['edit_file', 'attempt_completion'],
    root: dir, autonomy: 'auto_safe_tools', model: 'test', readFiles: [], readHashes: [],
    thread: [{ role: 'user', content: 'Subtask: change a' }, { role: 'assistant', content: 'I will edit a.', toolCalls: [{ id: 'c1', name: 'edit_file', input: { path: 'a.ts' } }] }],
    status: 'running', task: 'change a', turns: 1, ...over,
  });
}

// Point 2: a new message does not start helpers the run did not resume; the lead is told and decides.
it('holds cut-off helpers for a new message, says how to continue one, and continues it when asked', async () => {
  saveCut();
  const fresh = runner();
  await settle(120);
  expect(mocked).not.toHaveBeenCalled();
  const notes = fresh.takeNotes();
  expect(notes).toContain('Cut off by a restart');
  expect(notes).toContain('spawn_subagent {continue: "h1"');
  const went = await fresh.spawn({ role: 'explorer', task: 'carry on', continueFrom: 'h1' });
  expect(went).toMatchObject({ success: true, helperId: 'h1' });
  // It owns a.ts, which does not exist yet, so it writes before it can finish: more than one model call is expected.
  await fresh.wait(['h1'], { mode: 'all', timeoutMs: 5000 });
  expect(mocked).toHaveBeenCalled();
});

it('carries cut-off helpers on by itself when the run is being resumed', async () => {
  saveCut();
  const resumed = runner({ resuming: true });
  await settle(150);
  expect(mocked).toHaveBeenCalled();
  expect(resumed.takeNotes()).toContain('Resumed after a restart');
  // Let the carried-on helper end here, so it does not stay live for the tests after it.
  await resumed.wait(['h1'], { mode: 'all', timeoutMs: 5000 });
});

// Point 1: a helper with its own folder is carried on there, if the folder is still its worktree on or after its start.
function repoWithWorktree(): { repo: string; worktree: string; id: string; start: string } {
  const repo = path.join(dir, 'repo');
  spawnSync('mkdir', ['-p', repo]);
  const git = (args: string[]) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' });
  git(['init', '-q']);
  spawnSync('sh', ['-c', `echo x > ${repo}/README.md`]);
  git(['add', '.']);
  git(['commit', '-q', '-m', 'init']);
  const id = 'helper-run-1';
  const made = addWorktree(repo, id);
  expect(made.ok).toBe(true);
  const start = git(['rev-parse', 'HEAD']).stdout.trim();
  return { repo, worktree: made.path, id, start };
}

it('carries a helper with its own folder on in that folder, then hands its work over as a first run does', async () => {
  const { repo, worktree, id, start } = repoWithWorktree();
  persistRetainedHelper(SESSION_HOME, {
    id: 'h1', runId: 'run-old', role: 'implementer', owner: 'main', readOnly: false, toolNames: ['edit_file', 'attempt_completion'],
    root: worktree, autonomy: 'auto_safe_tools', model: 'test', readFiles: [], readHashes: [], thread: [{ role: 'user', content: 'Subtask: make x' }],
    status: 'running', task: 'make x', turns: 1, isolation: { id, path: worktree, startCommit: start },
  });
  const resumed = runner({ resuming: true, root: repo });
  await settle(150);
  expect(mocked).toHaveBeenCalled();
  // A wait also returns when the lead has a note to read (the resume line), so wait until the helper has ended.
  // Git runs for the hand-off are slow when the machine is busy, hence the long limit.
  for (let i = 0; i < 60 && resumed.views().find((v) => v.id === 'h1')?.state === 'running'; i += 1) await resumed.wait(['h1'], { mode: 'all', timeoutMs: 1000 });
  const done = await resumed.wait(['h1'], { mode: 'all', timeoutMs: 1000 });
  expect(done.text).toContain('its own copy');
});

it('reports a folder-helper whose folder is gone, with where its work was', async () => {
  const { repo, worktree, id, start } = repoWithWorktree();
  await rm(worktree, { recursive: true, force: true });
  persistRetainedHelper(SESSION_HOME, {
    id: 'h1', runId: 'run-old', role: 'implementer', owner: 'main', readOnly: false, toolNames: ['edit_file'],
    root: worktree, autonomy: 'auto_safe_tools', model: 'test', readFiles: [], readHashes: [], thread: [{ role: 'assistant', content: 'Half way.' }],
    status: 'running', task: 'make x', turns: 1, isolation: { id, path: worktree, startCommit: start },
  });
  const resumed = runner({ resuming: true, root: repo });
  await settle(120);
  expect(mocked).not.toHaveBeenCalled();
  expect(resumed.takeNotes()).toContain(worktree);
});

// Point 3: a helper with no output and nothing running is ended and tried once more; a second silence stops it.
it('ends a silent helper and tries it once more from its last save', async () => {
  mocked.mockImplementationOnce(hang);
  mocked.mockImplementationOnce(async () => finish('second try done'));
  const made = runner({ stallAfterMs: 150 });
  await made.spawn({ role: 'explorer', task: 'look', background: true });
  const done = await made.wait(['h1'], { mode: 'all', timeoutMs: 8000 });
  expect(mocked).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(mocked.mock.calls[1]![1])).toContain('went silent');
  expect(done.text).toContain('second try done');
});

it('leaves a helper alone while its model is still thinking, well past the silence limit', async () => {
  thinks.steps = 30;
  mocked.mockImplementation(async () => finish('thought it through'));
  const made = runner({ stallAfterMs: 600 });
  await made.spawn({ role: 'explorer', task: 'look', background: true });
  const done = await made.wait(['h1'], { mode: 'all', timeoutMs: 20_000 });
  expect(mocked).toHaveBeenCalledTimes(1);
  expect(done.text).toContain('thought it through');
});

it('stops a helper that goes silent twice, and says what is left', async () => {
  mocked.mockImplementation(hang);
  const made = runner({ stallAfterMs: 150 });
  await made.spawn({ role: 'explorer', task: 'look', background: true });
  const done = await made.wait(['h1'], { mode: 'all', timeoutMs: 8000 });
  expect(mocked).toHaveBeenCalledTimes(2);
  expect(done.text).toContain('went silent twice');
  expect(done.text).toContain('stopped');
});

// Point 4: a foreground failure is a typed result with a completed event, not a thrown error.
it('gives a foreground helper that fails a typed failure and a completed event, without throwing', async () => {
  mocked.mockRejectedValue(Object.assign(new Error('model not found'), { status: 404, retryAfterMs: 5000 }));
  const made = runner();
  const result = await made.spawn({ role: 'explorer', task: 'look', endOnOutage: true });
  expect(result).toMatchObject({ success: false, failure: { kind: 'model_missing', retryAfterMs: 5000, message: 'model not found' } });
});

it('says plainly when no check was recorded', async () => {
  const made = runner();
  const result = await made.spawn({ role: 'explorer', task: 'look' });
  expect(result.footer).toContain('Checks: none recorded.');
});

// The footer names the check a helper really ran, and flags a success claim its last check does not back up.
function callOnce(calls: Array<{ name: string; input: Record<string, unknown> }>): (...args: unknown[]) => Promise<AssistantTurn> {
  let index = 0;
  return async () => {
    const next = calls[index];
    index += 1;
    if (!next) return finish('done');
    seq += 1;
    return { text: '', stopReason: 'tool_use', toolCalls: [{ id: `c${seq}`, name: next.name, input: next.input }] };
  };
}

it('names a script check the helper ran, and flags its success claim when that check failed', async () => {
  await writeFile(path.join(dir, 'check.js'), "console.log('Tests 2 failed');\nprocess.exit(1);\n");
  mocked.mockImplementation(callOnce([{ name: 'run_command', input: { command: 'node', args: ['check.js'] } }]));
  const made = runner();
  const result = await made.spawn({ role: 'verifier', task: 'run the check' });
  expect(result.footer).toContain('Check failed: node check.js.');
  expect(result.footer).not.toContain('Checks: none recorded.');
  expect(result.footer).toContain('Not verified: its last check failed.');
});

it('lists the files an earlier attempt changed when a helper is continued', async () => {
  mocked.mockImplementation(callOnce([{ name: 'create_files', input: { files: [{ path: '.agent/tests/made.txt', content: 'x' }] } }]));
  const made = runner();
  const first = await made.spawn({ role: 'test-writer', task: 'write a note' });
  expect(first.footer).toContain('.agent/tests/made.txt');
  mocked.mockImplementation(callOnce([]));
  const second = await made.spawn({ role: 'test-writer', task: 'carry on', continueFrom: first.helperId });
  expect(second.footer).toContain('.agent/tests/made.txt');
  expect(second.footer).not.toContain('Changed files: none.');
});

