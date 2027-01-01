import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentRuntimeRequestSchema } from '../run/schemas';
import { createGoal, createRun, loadGoal, loadRun, updateRun, type GoalRecord } from '../goalStore';
import { closeRunRecord } from '../run/goalDriver';
import { resumeGoals, restartMessage, MAX_RESTARTS_WITHOUT_PROGRESS } from '../goalResume';
import { noteMission } from '../run/codeMode';
import { saveSessionThread } from '../sessionThreadStore';
import { askedFor, RESTART_HEADING } from '@/lib/code-space/clarificationAnswers';
import { resetPendingApprovals, restoreParkedApprovals } from '../pendingToolApproval';
import { readRunRecord, RunRecorder } from '../runIndex';
import type { AgentEvent } from '../events';
import { clearRunAbort, registerRunAbort } from '../runAbortRegistry';
import { resetPauseForTests, setPaused } from '../pauseSwitch';

// Whether the server holds a key for the provider. A run given its key only with the request has none to resume with.
const keys = vi.hoisted(() => ({ serverKey: true }));
vi.mock('@/lib/code-space/runtime/run/shared', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/code-space/runtime/run/shared')>();
  return { ...original, resolveProviderCredentials: async () => ({ apiKey: keys.serverKey ? 'server-key' : '' }) };
});

const ROOT = '/tmp/codoptic-resume-project';
let stateDir = '';
let started: GoalRecord[] = [];
const runAgain = async (goal: GoalRecord) => {
  started.push(goal);
};
// Resume only goals last touched before now: the restart is "now".
const restart = () => resumeGoals(Date.now() + 60_000, runAgain);

function request(sessionId: string, providerId: 'local' | 'freerouter' = 'local') {
  return AgentRuntimeRequestSchema.parse({
    sessionId,
    projectRoot: ROOT,
    projectName: 'Demo',
    messages: [{ role: 'user', content: 'Fix the failing test' }],
    providerId,
    model: 'model-a',
    mode: 'code',
    apiKey: 'secret-key-value',
  });
}

beforeEach(() => {
  stateDir = mkdtempSync(path.join(os.tmpdir(), 'codoptic-resume-'));
  vi.stubEnv('CODOPTIC_STATE_DIR', stateDir);
  started = [];
  keys.serverKey = true;
  resetPauseForTests();
});

afterEach(() => {
  resetPendingApprovals();
  resetPauseForTests();
  vi.unstubAllEnvs();
  rmSync(stateDir, { recursive: true, force: true });
});

describe('resuming Code-mode runs after a server stop', () => {
  it('starts again a run that was working, from its saved conversation, without the key', async () => {
    await createRun({ runId: 'run:1', root: ROOT, request: request('s1') });
    expect(await restart()).toEqual(['s1']);
    expect(started).toHaveLength(1);
    expect(started[0]?.kind).toBe('run');
    expect(started[0]?.runId).toBe('run:1');
    expect(JSON.stringify(started[0])).not.toContain('secret-key-value');
  });

  it('gives the request again when the run was cut off before its conversation was saved (it went looking for work in another project)', async () => {
    const asked = '/tidy:up Help me clean this folder, ask some questions';
    const told = { ...request('s-early'), messages: [{ role: 'user' as const, content: asked }] };
    await createRun({ runId: 'run:early', root: ROOT, request: told });
    const goal = (await loadRun('s-early'))!;
    const message = await restartMessage(goal, []);
    expect(message.startsWith(`${asked}\n\n${RESTART_HEADING}`)).toBe(true);
    expect(askedFor([...told.messages, { role: 'user', content: message }])).toBe(asked);

    // A conversation that was only told to carry on has not heard it either.
    const thread = { sessionId: 's-early', root: ROOT, savedAt: Date.now(), turns: 1, userMessageCount: 1 };
    await saveSessionThread({ ...thread, messages: [{ role: 'system', content: 'rules' }, { role: 'user', content: `${RESTART_HEADING} Carry on.` }] });
    expect(await restartMessage(goal, [])).toContain(asked);
    await saveSessionThread({ ...thread, messages: [{ role: 'system', content: 'rules' }, { role: 'user', content: 'Skill steps.\nHelp me clean this folder, ask some questions' }] });
    expect(await restartMessage(goal, ['One more thing.'])).toMatch(/^The server stopped[^]*One more thing\.$/);
  });

  it('never takes the restart note for the goal of the mission, and repairs one that was', () => {
    const mission = { goal: '', directions: [] as string[] };
    noteMission(mission, `${RESTART_HEADING} Carry on.`, true);
    expect(mission).toEqual({ goal: '', directions: [] });
    mission.goal = `${RESTART_HEADING} Carry on.`;
    noteMission(mission, `Clean the folder\n\n${RESTART_HEADING} Carry on.`, true);
    expect(mission).toEqual({ goal: 'Clean the folder', directions: [] });
    noteMission(mission, 'Leave the photos', false);
    noteMission(mission, `${RESTART_HEADING} Carry on.`, true);
    expect(mission).toEqual({ goal: 'Clean the folder', directions: ['Leave the photos'] });
  });

  it('counts the time helpers worked, though the main agent took no turn meanwhile (goal-long2: 28 minutes counted as 27 seconds)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const began = Date.now();
      await createRun({ runId: 'run:h', root: ROOT, request: request('sh') });
      const recorder = new RunRecorder({ runId: 'run:h', sessionId: 'sh', projectRoot: ROOT, projectName: 'Demo', mode: 'code', request: 'Build' });
      const worked = began + 28 * 60_000;
      vi.setSystemTime(worked);
      recorder.event({ id: 'e1', type: 'model.turn', runId: 'run:h', projectId: 'Demo', sessionId: 'sh', createdAt: worked, payload: {} } as AgentEvent);
      await vi.waitFor(async () => expect((await readRunRecord('run:h', () => true))?.updatedAt).toBe(worked));
      // Down for an hour, which is not working time.
      vi.setSystemTime(began + 88 * 60_000);
      await restart();
      expect(started[0]!.usedMs).toBeGreaterThanOrEqual(28 * 60_000);
      expect(started[0]!.usedMs).toBeLessThan(29 * 60_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not start a comparison again after a restart: it is a job the server stopped, and it would ask the person in its copy', async () => {
    // A comparison's runs carry the comparison's session id. Started again here they have no comparison to report to, so they asked.
    await createRun({ runId: 'run:cmp', root: ROOT, request: request('eval-0a1b2c3d4e5f') });
    expect(await restart()).toEqual([]);
    expect(started).toEqual([]);
    expect((await loadRun('eval-0a1b2c3d4e5f'))?.status).toBe('stopped');
  });

  it('does not start a run that ended on its own or was stopped', async () => {
    await createRun({ runId: 'run:2', root: ROOT, request: request('s2') });
    await closeRunRecord('s2', 'run:2', false);
    expect((await loadRun('s2'))?.status).toBe('done');
    expect(await restart()).toEqual([]);
    expect(started).toHaveLength(0);
  });

  it('stops asking to restart after two restarts without progress, and says why', async () => {
    await createRun({ runId: 'run:3', root: ROOT, request: request('s3') });
    expect(MAX_RESTARTS_WITHOUT_PROGRESS).toBe(2);
    await restart();
    await restart();
    expect(await restart()).toEqual([]);
    const record = await loadRun('s3');
    expect(record?.status).toBe('waiting');
    expect(record?.note).toMatch(/started again|Send a message/);
    expect(started).toHaveLength(2);
  });

  it('starts a run that was waiting for an approval again, so it can ask again, and does not count that as a failure', async () => {
    await createRun({ runId: 'run:4', root: ROOT, request: request('s4') });
    mkdirSync(path.join(stateDir, 'approvals'), { recursive: true });
    const now = Date.now();
    writeFileSync(
      path.join(stateDir, 'approvals', 'parked.json'),
      JSON.stringify([{ toolCallId: 't1', runId: 'run:4', name: 'run_command', input: {}, createdAt: now, expiresAt: now + 3_600_000 }]),
    );
    restoreParkedApprovals(now);
    expect(await restart()).toEqual(['s4']);
    expect(await loadRun('s4')).toMatchObject({ status: 'active', restartsWithoutProgress: 0 });
  });

  it('needs the person to start a run again when its key was given only with the request', async () => {
    keys.serverKey = false;
    await createRun({ runId: 'run:5', root: ROOT, request: request('s5', 'freerouter') });
    expect(await restart()).toEqual([]);
    const record = await loadRun('s5');
    expect(record?.status).toBe('waiting');
    expect(record?.note).toMatch(/API key/);
  });

  it('holds every restart while Pause all is on, and starts them when it is turned off', async () => {
    await createRun({ runId: 'run:6', root: ROOT, request: request('s6') });
    setPaused(true);
    expect(await restart()).toEqual([]);
    setPaused(false);
    expect(await restart()).toEqual(['s6']);
  });

  it('does not restart a run this process is still driving', async () => {
    await createRun({ runId: 'run:7', root: ROOT, request: request('s7') });
    const controller = registerRunAbort('run:7');
    try {
      expect(await restart()).toEqual([]);
    } finally {
      clearRunAbort('run:7');
      controller.abort();
    }
  });

  it('keeps a goal on its own record, apart from a run in the same session', async () => {
    await createGoal({ condition: 'tests pass', maxMs: 3_600_000, root: ROOT, request: request('s8') });
    await createRun({ runId: 'run:8', root: ROOT, request: request('s8') });
    expect((await loadGoal('s8'))?.kind).toBe('goal');
    expect((await loadRun('s8'))?.kind).toBe('run');
    await updateRun('s8', (record) => {
      record.status = 'done';
    });
    expect((await loadGoal('s8'))?.status).toBe('active');
  });
});

// A key typed with the request is never written to disk. After a restart the server's stored key is used when there is one, and
// said so; with none, the person is asked once, by an alert.
describe('resuming a run whose key was typed with its request', () => {
  it('resumes with the stored key and says so, and the typed key is not on disk', async () => {
    keys.serverKey = true;
    await createRun({ runId: 'run:k1', root: ROOT, request: request('k1', 'freerouter') });
    const askForKey = vi.fn(async () => undefined);
    expect(await resumeGoals(Date.now() + 60_000, runAgain, askForKey)).toEqual(['k1']);
    expect(askForKey).not.toHaveBeenCalled();
    const record = await loadRun('k1');
    expect(record?.note).toMatch(/Resumed with the stored key for freerouter/);
    expect(record?.keyTyped).toBe(true);
    const onDisk = readdirOf(stateDir).map((name) => readFileOf(stateDir, name)).join('\n');
    expect(onDisk).not.toContain('secret-key-value');
  });

  it('with no stored key it asks once, and a second restart does not ask again', async () => {
    keys.serverKey = false;
    await createRun({ runId: 'run:k2', root: ROOT, request: request('k2', 'freerouter') });
    const askForKey = vi.fn(async () => undefined);
    expect(await resumeGoals(Date.now() + 60_000, runAgain, askForKey)).toEqual([]);
    expect(askForKey).toHaveBeenCalledTimes(1);
    expect(await loadRun('k2')).toMatchObject({ status: 'waiting', keyAsked: true });
    // The run is waiting now, so a further restart leaves it alone: the question is not repeated.
    expect(await resumeGoals(Date.now() + 120_000, runAgain, askForKey)).toEqual([]);
    expect(askForKey).toHaveBeenCalledTimes(1);
  });
});

function readdirOf(dir: string): string[] {
  return readdirSync(dir, { recursive: true }).map(String);
}
function readFileOf(dir: string, name: string): string {
  try {
    return readFileSync(path.join(dir, name), 'utf8');
  } catch {
    return '';
  }
}
