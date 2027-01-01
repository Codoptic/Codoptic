import { describe, expect, it } from 'vitest';
import { exitCodeOf } from '../../../scripts/local-server.mjs';

// A child ended by a signal reports 128 plus the signal's number. The launcher reads 143 and 130 as the person's own stop.
describe('the exit code of the local server', () => {
  it('passes a normal exit code through', () => {
    expect(exitCodeOf(0, null)).toBe(0);
    expect(exitCodeOf(2, null)).toBe(2);
  });

  it('reports a child ended by TERM as 143 and by Ctrl-C as 130, not as a plain failure', () => {
    expect(exitCodeOf(null, 'SIGTERM')).toBe(143);
    expect(exitCodeOf(null, 'SIGINT')).toBe(130);
  });

  it('reports 0 when nothing is known', () => {
    expect(exitCodeOf(null, null)).toBe(0);
  });
});
