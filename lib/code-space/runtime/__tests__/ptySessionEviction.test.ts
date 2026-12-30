import { afterEach, describe, expect, it } from 'vitest';
import { createPtySession, disposePtySession, MAX_SESSIONS, type PtySession } from '../ptySessionManager';

// At the session limit, a new terminal must not close a live shell that an agent run is using. Fake sessions stand in for
// shells here: their processes are never started, so nothing real is signalled.

const store = globalThis as unknown as { __codopticPtySessions?: Map<string, PtySession> };
const added: string[] = [];

afterEach(() => {
  for (const id of added.splice(0)) disposePtySession(id);
});

function fakeSession(id: string, ownerRunId?: string, exitedAt?: number): PtySession {
  const now = Date.now();
  const session = {
    id,
    rootPath: process.cwd(),
    pty: { write: () => {}, kill: () => {}, resize: () => {}, process: 'fake' },
    createdAt: now,
    lastActiveAt: now,
    outputBuffer: [],
    outputBase: 0,
    outputEnd: 0,
    lastInputAt: now,
    lastOutputAt: now,
    ownerRunId,
    exitedAt,
    typed: { text: '', body: '', line: '', known: true },
    phoneInputSeq: 0,
    listeners: new Set(),
  } as unknown as PtySession;
  store.__codopticPtySessions ??= new Map();
  store.__codopticPtySessions.set(id, session);
  added.push(id);
  return session;
}

function fill(ownerRunId: string | undefined, exitedIndex?: number): string[] {
  const ids: string[] = [];
  for (let i = 0; i < MAX_SESSIONS; i += 1) {
    const id = `fake-${ownerRunId ?? 'user'}-${i}-${Math.random().toString(36).slice(2, 6)}`;
    fakeSession(id, ownerRunId, i === exitedIndex ? Date.now() - 1000 : undefined);
    ids.push(id);
  }
  return ids;
}

describe('a new terminal at the limit does not close a live agent shell', () => {
  it('refuses rather than closing a shell that a run is still using', () => {
    const ids = fill('run-a');
    expect(() => createPtySession(process.cwd(), 80, 24, 'run-b')).toThrow(/close one first/i);
    expect(ids.every((id) => store.__codopticPtySessions!.has(id))).toBe(true);
  });

  it('makes room by closing an exited shell first', () => {
    const ids = fill('run-a', 3);
    const created = createPtySession(process.cwd(), 80, 24, 'run-b');
    added.push(created.id);
    expect(store.__codopticPtySessions!.has(ids[3]!)).toBe(false);
    expect(ids.filter((id) => store.__codopticPtySessions!.has(id))).toHaveLength(MAX_SESSIONS - 1);
  });
});
