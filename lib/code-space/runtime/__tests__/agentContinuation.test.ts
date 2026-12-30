import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentRuntimeRequestSchema } from '../run/schemas';
import { continueSession, listAwayRuns, noteAwayRun, saveContinuation, type StartRun } from '../sessionContinuation';

let dir = '';
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'continue-agent-'));
  vi.stubEnv('CODOPTIC_STATE_DIR', dir);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

const started = (requests: Array<Record<string, unknown>>): StartRun => async (req, emit) => {
  requests.push(req as unknown as Record<string, unknown>);
  emit({ type: 'structured_event', event: { type: 'run.created', runId: 'r2' } } as never);
};

async function saved(agent?: { id: 'claude-code' | 'codex' | 'antigravity' | 'opencode'; model?: string }) {
  const request = AgentRuntimeRequestSchema.parse({ sessionId: 's', projectRoot: '/p', projectName: 'demo', messages: [{ role: 'user', content: 'Build it' }], ...(agent ? { agent } : {}) });
  await saveContinuation('r1', request);
}

describe('the agent of a conversation that goes on from a phone', () => {
  it('keeps the saved agent when the reply names none', async () => {
    await saved({ id: 'claude-code' });
    const requests: Array<Record<string, unknown>> = [];
    expect(await continueSession('s', 'r1', 'go', started(requests))).toMatchObject({ ok: true });
    expect(requests[0]?.agent).toEqual({ id: 'claude-code' });
  });

  it('sends the agent chosen for the next message, in place of the saved one', async () => {
    await saved({ id: 'claude-code' });
    const requests: Array<Record<string, unknown>> = [];
    await continueSession('s', 'r1', 'go', started(requests), undefined, undefined, { setup: { agent: { id: 'codex', model: 'gpt-5' } } });
    expect(requests[0]?.agent).toEqual({ id: 'codex', model: 'gpt-5' });
  });

  it('goes back to Codoptic\'s own agent when null is sent, and says so in the next request', async () => {
    await saved({ id: 'opencode' });
    const requests: Array<Record<string, unknown>> = [];
    await continueSession('s', 'r1', 'go', started(requests), undefined, undefined, { setup: { agent: null } });
    expect(requests[0]).not.toHaveProperty('agent');
  });

  it('uses Codoptic\'s own agent when none was saved', async () => {
    await saved();
    const requests: Array<Record<string, unknown>> = [];
    await continueSession('s', 'r1', 'go', started(requests));
    expect(requests[0]).not.toHaveProperty('agent');
  });
});

describe('the note of a run started away from the page', () => {
  it('is written to one folder, though the state folder changes while it is being written', async () => {
    const other = path.join(dir, 'other');
    const noted = noteAwayRun({ sessionId: 's', fromRunId: 'r1', runId: 'r2', text: 'go', startedAt: 1 });
    vi.stubEnv('CODOPTIC_STATE_DIR', other);
    await noted;
    expect(await listAwayRuns()).toEqual([]);
    vi.stubEnv('CODOPTIC_STATE_DIR', dir);
    expect(await listAwayRuns()).toMatchObject([{ runId: 'r2' }]);
  });
});
