import { mkdtemp, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AssistantTurn, ProviderSession } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import type { AutonomyLevel } from '@/lib/code-space/domain';
import { removeRetainedHelpersOf } from '../helperRetain';
import { SubagentRunner } from '../subagentRunner';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import type { CodeAgentContext } from '../toolExecutor';
import { alreadyRead } from './alreadyRead';

vi.mock('@/lib/agent/providers', () => {
  const chatTurnWithTools = vi.fn();
  return {
    chatTurnWithTools,
    chatTurnWithToolsStream: async function* (...args: unknown[]) {
      yield { type: 'final', turn: await chatTurnWithTools(...args) };
    },
  };
});

const mocked = vi.mocked(chatTurnWithTools);
const SESSION: ProviderSession = { id: 'openai', model: 'test', apiKey: '' };
const finish = (summary: string): AssistantTurn => ({ text: '', stopReason: 'end_turn', toolCalls: [{ id: `done-${summary}`, name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary } }] });

let dir: string;
let runners: SubagentRunner[] = [];
const kept = process.env.CODOPTIC_STATE_DIR;

beforeEach(async () => {
  dir = await mkdtemp(path.join(process.cwd(), '.tmp-helper-next-'));
  process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
  runners = [];
  mocked.mockReset();
  mocked.mockImplementation(async (_session, messages) => finish(JSON.stringify(messages).includes('FIRST-TASK') ? 'knows the first task' : 'knows nothing'));
});
afterEach(async () => {
  for (const runner of runners) runner.dispose();
  if (kept === undefined) delete process.env.CODOPTIC_STATE_DIR; else process.env.CODOPTIC_STATE_DIR = kept;
  await rm(dir, { recursive: true, force: true });
});

/** The runner of one message: every message is a new run. */
function message(runId: string, options: { sessionId?: string; root?: string; autonomy?: AutonomyLevel } = {}): SubagentRunner {
  const ctx = {
    root: options.root ?? dir, runId, projectId: 'p', sessionId: options.sessionId ?? 'talk', autonomy: options.autonomy ?? 'auto_safe_tools',
    emit: () => {}, emitRuntime: async () => {}, ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(),
    readFiles: alreadyRead(), artifacts: new Map(), checkpoints: [], registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
  } as unknown as CodeAgentContext;
  const runner = new SubagentRunner(ctx, SESSION, 'demo');
  runners.push(runner);
  return runner;
}
const start = (runner: SubagentRunner, role = 'explorer') => runner.spawn({ role, task: 'FIRST-TASK' });
const goOn = (runner: SubagentRunner, id = 'h1') => runner.spawn({ role: 'explorer', task: 'and then?', continueFrom: id });

// Live, 30 December 2026: "ask the same helper" in the next message was refused three times, then a new helper took the id h1.
it('goes on with a helper in the next message, and gives a new one its own id', async () => {
  expect((await start(message('run-1'))).helperId).toBe('h1');
  const next = message('run-2');
  expect(await goOn(next)).toMatchObject({ success: true, helperId: 'h1', summary: expect.stringContaining('knows the first task') });
  expect((await next.spawn({ role: 'explorer', task: 'something else' })).helperId).toBe('h2');
});

it('names the helpers that can be continued when the id is wrong', async () => {
  await start(message('run-1'));
  expect((await goOn(message('run-2'), 'h9')).summary).toContain('You can continue: h1 (explorer).');
});

it('keeps helpers to their own conversation and folder', async () => {
  await start(message('run-1'));
  expect((await goOn(message('run-2', { sessionId: 'other' }))).success).toBe(false);
  expect((await goOn(message('run-3', { root: path.join(dir, 'state') }))).success).toBe(false);
});

it('gives a helper no more access than the message that continues it has', async () => {
  await start(message('run-1'), 'implementer');
  const saved = (runner: SubagentRunner) => (runner as unknown as { helpers: Map<string, { autonomy: AutonomyLevel }> }).helpers.get('h1')?.autonomy;
  expect(saved(message('run-2'))).toBe('auto_safe_tools');
  expect(saved(message('run-3', { autonomy: 'suggest_only' }))).toBe('suggest_only');
});

it('deletes what helpers kept when the conversation is deleted', async () => {
  await start(message('run-1'));
  const store = path.join(dir, 'state', '_helper-retain');
  expect(await readdir(store)).toHaveLength(1);
  removeRetainedHelpersOf(['talk']);
  expect(await readdir(store)).toHaveLength(0);
  expect((await goOn(message('run-2'))).success).toBe(false);
});
