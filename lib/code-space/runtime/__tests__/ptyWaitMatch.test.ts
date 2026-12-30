import { describe, expect, it } from 'vitest';
import { disposePtySession, waitForPtySession, writePtySession, type PtySession } from '../ptySessionManager';

/** A session with no shell behind it: the output is put in by the test, and the input is only recorded. */
function fakeSession(id: string, earlier: string): PtySession {
  const now = Date.now();
  const session = {
    id,
    rootPath: process.cwd(),
    pty: { write: () => {}, kill: () => {}, resize: () => {}, process: 'fake' },
    createdAt: now,
    lastActiveAt: now,
    outputBuffer: [earlier],
    outputBase: 0,
    outputEnd: earlier.length,
    lastInputAt: now,
    lastOutputAt: now,
    typed: { text: '', body: '', line: '', known: true },
    phoneInputSeq: 0,
    listeners: new Set(),
  } as unknown as PtySession;
  const store = globalThis as unknown as { __codopticPtySessions?: Map<string, PtySession> };
  store.__codopticPtySessions ??= new Map();
  store.__codopticPtySessions.set(id, session);
  return session;
}

/** Output as the shell would print it: appended to the buffer the way the data handler does. */
function print(session: PtySession, text: string) {
  session.outputBuffer.push(text);
  session.outputEnd += text.length;
  session.lastOutputAt = Date.now();
}

describe('waitForPtySession matches only output that arrived since the last write', () => {
  it('does not match a pattern that was printed before the write it waits for', async () => {
    const session = fakeSession('wait-old-output', 'Password: READY\n');
    try {
      writePtySession(session.id, 'ls\n');
      const result = await waitForPtySession(session.id, { pattern: 'READY', timeoutMs: 300, pollMs: 50 });
      expect(result!.matched).toBe(false);
    } finally {
      disposePtySession(session.id);
    }
  });

  it('matches output that arrived between the write and the wait, at once', async () => {
    const session = fakeSession('wait-between', 'old\n');
    try {
      writePtySession(session.id, 'make\n');
      print(session, 'build READY\n');
      const started = Date.now();
      const result = await waitForPtySession(session.id, { pattern: 'READY', timeoutMs: 5_000, pollMs: 50 });
      expect(result!.matched).toBe(true);
      expect(Date.now() - started).toBeLessThan(1_000);
    } finally {
      disposePtySession(session.id);
    }
  });

  it('with nothing written, matches only output that arrives during the call', async () => {
    const session = fakeSession('wait-no-write', 'READY from before\n');
    try {
      setTimeout(() => print(session, 'READY now\n'), 100);
      const result = await waitForPtySession(session.id, { pattern: 'READY', timeoutMs: 5_000, pollMs: 25 });
      expect(result!.matched).toBe(true);
    } finally {
      disposePtySession(session.id);
    }
  });
});

describe('waitForPtySession does not match output a previous wait already returned', () => {
  it('does not match again a pattern the earlier wait already matched, with nothing written since', async () => {
    const session = fakeSession('wait-already-seen', 'old\n');
    try {
      writePtySession(session.id, 'make\n');
      print(session, 'build READY\n');
      const first = await waitForPtySession(session.id, { pattern: 'READY', timeoutMs: 5_000, pollMs: 50 });
      expect(first!.matched).toBe(true);
      const second = await waitForPtySession(session.id, { pattern: 'READY', timeoutMs: 300, pollMs: 50 });
      expect(second!.matched).toBe(false);
    } finally {
      disposePtySession(session.id);
    }
  });
});
