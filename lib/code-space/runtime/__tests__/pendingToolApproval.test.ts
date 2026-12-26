import { afterEach, describe, expect, it } from 'vitest';
import {
  approveForSession,
  getParkedToolCall,
  takeParkedToolCall,
  isApprovedForSession,
  parkToolCall,
  resetPendingApprovals,
  resolveApproval,
  sessionApprovalKey,
  waitForApproval,
} from '../pendingToolApproval';

const park = (id: string) => parkToolCall({ toolCallId: id, runId: 'r1', name: 'run_command', input: { command: 'npm', args: ['test'] }, createdAt: 0 });

afterEach(() => resetPendingApprovals());

describe('pending tool approval', () => {
  it('buffers an approval that arrives before the waiter registers', async () => {
    park('a');
    expect(resolveApproval('a', 'approved')).toBe(true);
    await expect(waitForApproval('a')).resolves.toBe('approved');
    expect(getParkedToolCall('a')).toBeUndefined();
  });

  it('an approval buffered for a call that was taken back does not answer a later call with the same id (audit F-10)', async () => {
    park('reused');
    // The emit after parking failed, so the call was taken back before its waiter registered.
    resolveApproval('reused', 'approved');
    takeParkedToolCall('reused');
    park('reused');
    const pending = waitForApproval('reused', undefined, 0);
    resolveApproval('reused', 'rejected');
    await expect(pending).resolves.toBe('rejected');
  });

  it('a Stop beats an approval that was buffered before the waiter registered (QA P-2)', async () => {
    park('stop-1');
    resolveApproval('stop-1', 'approved');
    const stopped = new AbortController();
    stopped.abort();
    await expect(waitForApproval('stop-1', stopped.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(getParkedToolCall('stop-1')).toBeUndefined();
  });

  it('a buffered approval still wins when nothing was stopped', async () => {
    park('stop-2');
    resolveApproval('stop-2', 'approved');
    await expect(waitForApproval('stop-2', new AbortController().signal)).resolves.toBe('approved');
  });

  it('times out and clears the parked call', async () => {
    park('b');
    await expect(waitForApproval('b', undefined, 5)).resolves.toBe('timeout');
    expect(getParkedToolCall('b')).toBeUndefined();
  });

  it('clears the parked call on abort', async () => {
    park('c');
    const ac = new AbortController();
    const pending = waitForApproval('c', ac.signal);
    ac.abort();
    await expect(pending).rejects.toThrow();
    expect(getParkedToolCall('c')).toBeUndefined();
  });

  it('scopes session approvals to one run and exact command args', () => {
    approveForSession(sessionApprovalKey('run_command', { command: 'npm', args: ['test'] }, 'r1'));
    expect(isApprovedForSession(sessionApprovalKey('run_command', { command: 'npm', args: ['test'] }, 'r1'))).toBe(true);
    expect(isApprovedForSession(sessionApprovalKey('run_command', { command: 'npm', args: ['publish'] }, 'r1'))).toBe(false);
    expect(isApprovedForSession(sessionApprovalKey('run_command', { command: 'npm', args: ['test'] }, 'r2'))).toBe(false);
  });

  it('refuses decisions for unknown calls', () => {
    expect(resolveApproval('nope', 'approved')).toBe(false);
  });
});
