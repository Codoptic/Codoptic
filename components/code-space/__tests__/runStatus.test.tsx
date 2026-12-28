import { describe, expect, it } from 'vitest';
import { describeRunStatus } from '../workspace/runStatus';

describe('describeRunStatus', () => {
  it('announces working, reconnecting and terminal states distinctly', () => {
    expect(describeRunStatus({ isRunning: true })).toBe('Agent is working.');
    expect(describeRunStatus({ isRunning: true, takingAWhile: true })).toBe('The model is taking a while.');
    expect(describeRunStatus({ isRunning: true, reconnecting: { attempt: 2, max: 5 } })).toMatch(/Reconnecting, attempt 2 of 5/);
    expect(describeRunStatus({ isRunning: false, sessionStatus: 'cancelled' })).toBe('Run cancelled.');
    expect(describeRunStatus({ isRunning: false, sessionStatus: 'blocked' })).toMatch(/error/);
    expect(describeRunStatus({ isRunning: false, sessionStatus: 'verified' })).toBe('Run complete.');
    expect(describeRunStatus({ isRunning: false, sessionStatus: 'idle' })).toBe('');
  });

  it('puts a steer failure ahead of everything else', () => {
    expect(describeRunStatus({ isRunning: true, steerError: 'boom' })).toBe('Could not send your message: boom');
  });

  it('announces a reattached run and an interrupted one', () => {
    expect(describeRunStatus({ isRunning: true, reattached: true })).toBe('Reconnected to the running task.');
    expect(describeRunStatus({ isRunning: false, sessionStatus: 'interrupted' })).toBe('Run was interrupted.');
  });

  // QA pass 3 QA-08: offline, the panel showed nothing about the connection.
  it('says so while the browser is offline, and leaves the reconnect count to take over once retries start', () => {
    expect(describeRunStatus({ isRunning: true, offline: true })).toMatch(/offline.*keeps running.*reconnects/i);
    expect(describeRunStatus({ isRunning: true, offline: true, reconnecting: { attempt: 1, max: 5 } })).toMatch(/Reconnecting, attempt 1 of 5/);
    expect(describeRunStatus({ isRunning: false, offline: true, sessionStatus: 'verified' })).toBe('Run complete.');
  });
});
