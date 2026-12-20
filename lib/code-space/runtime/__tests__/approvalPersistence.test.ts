import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  RESTORED_RETENTION_MS,
  claimApprovalDecision,
  listRestoredApprovals,
  parkToolCall,
  resetPendingApprovals,
  restoreParkedApprovals,
  takeParkedToolCall,
  waitForApproval,
} from '../pendingToolApproval';

// Long-horizon audit, group E (E1, E3): a parked approval is written to disk with its expiry. After a restart it is
// restored for the record, but it cannot be answered: the run that asked has ended. An expired one is dropped.

let stateDir: string;
const before = process.env.CODOPTIC_STATE_DIR;

beforeEach(async () => {
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'approvals-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
  resetPendingApprovals();
});

afterEach(async () => {
  if (before === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = before;
  resetPendingApprovals();
  await rm(stateDir, { recursive: true, force: true });
});

describe('parked approvals survive a restart (audit E1, E3)', () => {
  it('writes a parked call to disk with its expiry', async () => {
    const now = Date.now();
    parkToolCall({ toolCallId: 'tc-1', runId: 'run-1', name: 'run_command', input: { command: 'make' }, createdAt: now });
    const file = JSON.parse(await readFile(path.join(stateDir, 'approvals', 'parked.json'), 'utf8')) as Array<{ toolCallId: string; expiresAt: number }>;
    expect(file.map((entry) => entry.toolCallId)).toEqual(['tc-1']);
    // No answer time limit applies, so the record is kept for a day (it cannot be answered after a restart).
    expect(file[0]?.expiresAt).toBe(now + RESTORED_RETENTION_MS);
  });

  it('writes no secret to disk, while the live call keeps the real value it will run with', async () => {
    // scan: fixture. These are made-up values shaped like keys; none is live.
    const fakeKey = ['sk', 'test', 'abcdefghijklmnopqrstuvwx'].join('-');
    const fakeToken = ['ghp', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123'].join('_');
    parkToolCall({
      toolCallId: 'tc-secret',
      runId: 'run-1',
      name: 'run_command',
      input: { command: `curl -H "Authorization: Bearer ${fakeToken}" https://example.test`, env: { API_KEY: fakeKey, MODE: 'ci' }, args: ['--key', fakeKey] },
      createdAt: Date.now(),
    });
    const raw = await readFile(path.join(stateDir, 'approvals', 'parked.json'), 'utf8');
    expect(raw).not.toContain(fakeKey);
    expect(raw).not.toContain(fakeToken);
    expect(raw).toContain('[REDACTED]');
    // Everything that is not a secret is kept, so the record still says what was asked.
    expect(raw).toContain('https://example.test');
    expect(raw).toContain('"MODE": "ci"');
    // The call that will actually run is untouched.
    const live = takeParkedToolCall('tc-secret');
    expect(JSON.stringify(live?.input)).toContain(fakeKey);
  });

  it('removes the record once the call is taken', async () => {
    parkToolCall({ toolCallId: 'tc-2', runId: 'run-1', name: 'run_command', input: {}, createdAt: Date.now() });
    takeParkedToolCall('tc-2');
    const file = JSON.parse(await readFile(path.join(stateDir, 'approvals', 'parked.json'), 'utf8')) as unknown[];
    expect(file).toEqual([]);
  });

  it('restores an unexpired approval for the record, and refuses to answer it', () => {
    const now = Date.now();
    parkToolCall({ toolCallId: 'tc-3', runId: 'run-old', name: 'run_command', input: {}, createdAt: now });
    resetPendingApprovals(); // the process restarts: memory is gone, the file is not
    restoreParkedApprovals(now + 1_000);
    expect(listRestoredApprovals().map((call) => call.toolCallId)).toEqual(['tc-3']);
    expect(claimApprovalDecision('tc-3')).toEqual({ ok: false, reason: 'not_waiting' });
  });

  it('drops an approval whose expiry has passed', () => {
    const now = Date.now();
    parkToolCall({ toolCallId: 'tc-4', runId: 'run-old', name: 'run_command', input: {}, createdAt: now });
    resetPendingApprovals();
    restoreParkedApprovals(now + RESTORED_RETENTION_MS + 1);
    expect(listRestoredApprovals()).toEqual([]);
  });

  it('a timed-out wait removes the record from disk too', async () => {
    parkToolCall({ toolCallId: 'tc-5', runId: 'run-1', name: 'run_command', input: {}, createdAt: Date.now() });
    await expect(waitForApproval('tc-5', undefined, 5)).resolves.toBe('timeout');
    const file = JSON.parse(await readFile(path.join(stateDir, 'approvals', 'parked.json'), 'utf8')) as unknown[];
    expect(file).toEqual([]);
  });
});

describe('a restored approval keeps the expiry it was stored with (QA2 F6)', () => {
  it('is not dropped or extended when the timeout setting differs after the restart', async () => {
    const now = Date.now();
    const storedExpiry = now + 5 * 60 * 60_000;
    await mkdir(path.join(stateDir, 'approvals'), { recursive: true });
    await writeFile(
      path.join(stateDir, 'approvals', 'parked.json'),
      JSON.stringify([{ toolCallId: 'tc-old', runId: 'run-old', name: 'run_command', input: {}, createdAt: now - 2 * 60 * 60_000, expiresAt: storedExpiry }]),
    );
    const savedTimeout = process.env.CODE_SPACE_APPROVAL_TIMEOUT_MS;
    process.env.CODE_SPACE_APPROVAL_TIMEOUT_MS = '900000'; // 15 minutes: createdAt + 15 min is long past
    try {
      restoreParkedApprovals(now);
      expect(listRestoredApprovals().map((call) => call.toolCallId)).toEqual(['tc-old']);
      const file = JSON.parse(await readFile(path.join(stateDir, 'approvals', 'parked.json'), 'utf8')) as Array<{ toolCallId: string; expiresAt: number }>;
      expect(file.map((entry) => [entry.toolCallId, entry.expiresAt])).toEqual([['tc-old', storedExpiry]]);
    } finally {
      if (savedTimeout === undefined) delete process.env.CODE_SPACE_APPROVAL_TIMEOUT_MS;
      else process.env.CODE_SPACE_APPROVAL_TIMEOUT_MS = savedTimeout;
    }
  });
});
