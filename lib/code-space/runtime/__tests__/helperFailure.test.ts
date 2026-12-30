import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ProviderSession } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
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
let dir: string;
let runners: SubagentRunner[] = [];
const kept = process.env.CODOPTIC_STATE_DIR;

beforeEach(async () => {
  dir = await mkdtemp(path.join(process.cwd(), '.tmp-helper-failure-'));
  process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
  runners = [];
  mocked.mockReset();
});
afterEach(async () => {
  for (const runner of runners) runner.dispose();
  if (kept === undefined) delete process.env.CODOPTIC_STATE_DIR; else process.env.CODOPTIC_STATE_DIR = kept;
  // A background save may still be writing its last copy: retry the removal rather than fail the test.
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

function runner(): SubagentRunner {
  const ctx = {
    root: dir, runId: 'run-f', projectId: 'p', sessionId: 'failure', autonomy: 'auto_safe_tools',
    emit: () => {}, emitRuntime: async () => {}, ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(),
    readFiles: alreadyRead(), artifacts: new Map(), checkpoints: [], registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
  } as unknown as CodeAgentContext;
  const made = new SubagentRunner(ctx, SESSION, 'demo');
  runners.push(made);
  return made;
}

// A failed helper's result says why, typed: the provider's kind, and the wait it asked for, so a caller can wait out a limit.
it('gives a failed helper a typed failure with the wait the provider asked for', async () => {
  mocked.mockRejectedValue(Object.assign(new Error('model not found'), { status: 404, retryAfterMs: 5000 }));
  const made = runner();
  await made.spawn({ role: 'explorer', task: 'look', background: true, endOnOutage: true });
  await made.wait(['h1'], { mode: 'all', timeoutMs: 5000 });
  const tracked = (made as unknown as { tracked: Map<string, { failure?: unknown; state: string }> }).tracked.get('h1')!;
  expect(tracked.state).toBe('failed');
  expect(tracked.failure).toEqual({ kind: 'model_missing', retryAfterMs: 5000, message: 'model not found' });
});

it('gives a failure with no provider kind the generic kind and no wait', async () => {
  mocked.mockRejectedValue(new Error('something odd'));
  const made = runner();
  await made.spawn({ role: 'explorer', task: 'look', background: true });
  await made.wait(['h1'], { mode: 'all', timeoutMs: 5000 });
  const tracked = (made as unknown as { tracked: Map<string, { failure?: unknown }> }).tracked.get('h1')!;
  expect(tracked.failure).toEqual({ kind: 'error', message: 'something odd' });
});
