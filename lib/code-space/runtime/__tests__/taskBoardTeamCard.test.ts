import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAgentEvent } from '../events';
import { getEventStore } from '../eventStore';
import { registerHelpers, unregisterHelpers } from '../helperBoard';
import { beginHelperWork } from '../helperWork';
import { helperHome } from '../helperRetain';
import { clearRunAbort, registerRunAbort } from '../runAbortRegistry';
import { listTasks } from '../taskBoard';
import { recordTeamDecision, recordTeamMember } from '../team/teamStore';

// The run's record is read from the run index; the rest (the team file, the log, the live helpers) is real.
vi.mock('../runIndex', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../runIndex')>();
  return { ...actual, readRunRecord: vi.fn() };
});

const { readRunRecord } = await import('../runIndex');
const RUN = `run:team-card-${process.pid}-${Date.now()}`;
const SESSION = `session-team-card-${process.pid}-${Date.now()}`;
let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'codoptic-team-card-'));
  vi.stubEnv('CODOPTIC_STATE_DIR', dir);
  vi.stubEnv('CODE_SPACE_EVENT_STORE_DIR', path.join(dir, 'events'));
  registerRunAbort(RUN);
  vi.mocked(readRunRecord).mockResolvedValue({ runId: RUN, sessionId: SESSION, projectRoot: dir, projectName: 'proj', state: 'working' } as never);
});
afterEach(async () => {
  unregisterHelpers(RUN, {} as never);
  clearRunAbort(RUN);
  vi.unstubAllEnvs();
  vi.mocked(readRunRecord).mockReset();
  await rm(dir, { recursive: true, force: true });
});

describe('the team card while its run is live', () => {
  it('shows a foreground helper that is working as working, not as failed and did not start', async () => {
    const key = helperHome(RUN, SESSION);
    recordTeamDecision(dir, key, { team: true, reason: 'Three parts', title: 'Plan', runId: RUN });
    recordTeamMember(dir, key, { helperId: 'h1', role: 'implementer', items: [], files: [] }, RUN);
    recordTeamMember(dir, key, { helperId: 'h2', role: 'implementer', items: [], files: [] }, RUN);
    // h1 is a foreground helper still working: this process lists only the background helpers, so it is not in the views.
    await getEventStore().append(createAgentEvent({ type: 'subagent.started', sessionId: SESSION, runId: RUN, payload: { helperId: 'h1', role: 'implementer', task: 'Write alpha', background: false } }));
    registerHelpers(RUN, { views: () => [], ready: async () => undefined } as never);
    beginHelperWork({ runId: RUN, id: 'h1', role: 'implementer', task: 'Write alpha', read: () => [] });

    const { team } = await listTasks(SESSION, RUN);
    const [h1, h2] = team!.members;
    expect(h1).toMatchObject({ helperId: 'h1', state: 'running', doing: 'Starting' });
    expect(h1!.outcome).toBeUndefined();
    // A member with no start in the log never started: that one stays "Did not start".
    expect(h2).toMatchObject({ helperId: 'h2', state: 'failed', outcome: 'Did not start' });
  });
});
