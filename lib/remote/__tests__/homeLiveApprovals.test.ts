import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { clearRunAbort, registerRunAbort } from '@/lib/code-space/runtime/runAbortRegistry';
import { parkToolCall, takeParkedToolCall } from '@/lib/code-space/runtime/pendingToolApproval';
import { home } from '../inbox';

// Two runs of one conversation: the first asked a question and is still live, parked on an approval; the second started later.
// The phone's home view must still show the first run's approval, as the terminal does.
let dir = '';
const saved = process.env.CODOPTIC_STATE_DIR;
const now = Date.now();
const LIVE = ['run-old', 'run-new'];

function writeRecord(runId: string, fields: Record<string, unknown>) {
  const runs = path.join(dir, '_runs');
  mkdirSync(runs, { recursive: true });
  const file = path.join(runs, `${createHash('sha256').update(runId).digest('hex').slice(0, 32)}.json`);
  writeFileSync(file, JSON.stringify({ version: 1, runId, sessionId: 'sess-1', projectRoot: dir, projectName: 'demo', title: 'Fix the build', mode: 'code', tokens: 0, turns: 1, pid: process.pid, ...fields }));
}

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'home-live-'));
  process.env.CODOPTIC_STATE_DIR = dir;
  writeRecord('run-old', { state: 'waiting', note: 'It has a question for you.', startedAt: now - 60_000, updatedAt: now - 50_000 });
  writeRecord('run-new', { state: 'working', startedAt: now - 1_000, updatedAt: now - 1_000 });
  for (const id of LIVE) registerRunAbort(id);
  parkToolCall({ toolCallId: 'appr-old', runId: 'run-old', name: 'run_command', input: { command: 'npm test' }, createdAt: now - 40_000, cwd: dir });
});

afterEach(() => {
  takeParkedToolCall('appr-old');
  for (const id of LIVE) clearRunAbort(id);
  if (saved === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = saved;
  rmSync(dir, { recursive: true, force: true });
});

describe('the phone home view shows a live run\'s approval', () => {
  it('still shows it when a later run in the same conversation has started', async () => {
    const view = await home();
    expect(view.needs.map((need) => need.toolCallId)).toContain('appr-old');
  });
});
