import { describe, expect, it } from 'vitest';
import { armForegroundDetach, clearForegroundDetach, requestForegroundDetach } from '../foregroundDetach';

describe('sending a running command to the background', () => {
  it('signals the command that is running in that run, and nothing after it ends', () => {
    const signal = armForegroundDetach('run-bg');
    expect(signal.aborted).toBe(false);
    expect(requestForegroundDetach('run-bg')).toBe(true);
    expect(signal.aborted).toBe(true);
    clearForegroundDetach('run-bg');
    expect(requestForegroundDetach('run-bg')).toBe(false);
  });
});
