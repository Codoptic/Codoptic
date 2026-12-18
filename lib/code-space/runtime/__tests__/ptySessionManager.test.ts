import { describe, expect, it } from 'vitest';
import { resolveInteractiveShell } from '../ptySessionManager';

describe('resolveInteractiveShell', () => {
  it('returns a shell executable path', () => {
    const shell = resolveInteractiveShell();
    expect(shell.trim().length).toBeGreaterThan(0);
  });
});

describe('disposeRunPtySessions', () => {
  it('closes only the sessions opened by that run', async () => {
    const { createPtySession, disposeRunPtySessions, getPtySession, disposePtySession } = await import('../ptySessionManager');
    const mine = createPtySession(process.cwd(), 80, 24, 'run-a');
    const other = createPtySession(process.cwd(), 80, 24, 'run-b');
    const user = createPtySession(process.cwd());
    try {
      expect(disposeRunPtySessions('run-a')).toBe(1);
      expect(getPtySession(mine.id)).toBeUndefined();
      expect(getPtySession(other.id)).toBeDefined();
      expect(getPtySession(user.id)).toBeDefined();
    } finally {
      disposePtySession(other.id);
      disposePtySession(user.id);
    }
  });
});
