import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadTeam, saveTeam, teamFileOf, updateTeam, type TeamFile } from '../team/teamStore';

// The team record and mailbox of a conversation: saved whole, kept over a restart, and an old conversation loads as before.

let stateDir: string;
const ROOT = '/projects/team-store-test';
const previous = process.env.CODOPTIC_STATE_DIR;

beforeEach(async () => {
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'team-store-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
});
afterEach(async () => {
  if (previous === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = previous;
  await rm(stateDir, { recursive: true, force: true });
});

const sample = (): TeamFile => ({
  team: {
    title: 'Fix three modules',
    mode: 'team',
    reason: 'Three modules with no shared file.',
    members: [{ helperId: 'h1', role: 'writer', items: ['t1'], files: ['a.ts'] }],
    startedAt: 1,
    updatedAt: 2,
  },
  mail: [{ id: 'm1', from: 'h1', to: 'h2', text: 'The signature is X.', state: 'queued', sentAt: 3 }],
});

describe('team store', () => {
  it('loads an empty team for a conversation that has none, so an old conversation behaves as before', () => {
    const loaded = loadTeam(ROOT, 'session:old');
    expect(loaded).toEqual({ mail: [] });
    expect(existsSync(teamFileOf(ROOT, 'session:old'))).toBe(false);
  });

  it('keeps the record and the mailbox over a restart (a fresh read from disk)', () => {
    saveTeam(ROOT, 'session:a', sample());
    // A restart is a new process: nothing is kept in memory, so the read below is the only source.
    expect(loadTeam(ROOT, 'session:a')).toEqual(sample());
  });

  it('writes the whole file at once and leaves no temporary file beside it', () => {
    saveTeam(ROOT, 'session:b', sample());
    saveTeam(ROOT, 'session:b', { mail: [] });
    const folder = path.dirname(teamFileOf(ROOT, 'session:b'));
    expect(readdirSync(folder).filter((name) => name.endsWith('.tmp'))).toEqual([]);
    expect(loadTeam(ROOT, 'session:b')).toEqual({ mail: [] });
  });

  it('reads a damaged file as an empty team instead of failing the run', () => {
    saveTeam(ROOT, 'session:c', sample());
    writeFileSync(teamFileOf(ROOT, 'session:c'), '{"team": ', 'utf8');
    expect(loadTeam(ROOT, 'session:c')).toEqual({ mail: [] });
  });

  it('keeps two conversations of one folder apart', () => {
    saveTeam(ROOT, 'session:one', sample());
    expect(loadTeam(ROOT, 'session:two')).toEqual({ mail: [] });
    expect(loadTeam(ROOT, 'session:one').team?.title).toBe('Fix three modules');
  });

  it('updates in one step: the change is on disk when the call returns', () => {
    updateTeam(ROOT, 'session:d', (data) => {
      data.mail.push({ id: 'm1', from: 'h1', to: 'h2', text: 'Hello.', state: 'queued', sentAt: 1 });
    });
    const text = readFileSync(teamFileOf(ROOT, 'session:d'), 'utf8');
    expect(JSON.parse(text).mail[0].text).toBe('Hello.');
  });
});
