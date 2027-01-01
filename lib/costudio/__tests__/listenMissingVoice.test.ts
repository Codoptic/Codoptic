import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { project } from './fixtures';
import { listenTo, type ListenDeps } from '../listen';

const dir = mkdtempSync(path.join(tmpdir(), 'listen-voice-'));
const file = path.join(dir, 'line.m4a');
writeFileSync(file, 'sound');
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('a line in a voice this Mac does not have', () => {
  it.each([['Daniel', 'Daniel'], ['Voice of another Mac', 'Samantha']])('%s is heard in %s, as the finished film says it', async (asked, heard) => {
    const speak = vi.fn(async () => ({ file, seconds: 1, words: [] }));
    const deps = { readProject: async () => project(), storeAsset: async () => ({ ok: true, id: 'a'.repeat(64) }), speak, workDir: () => dir, freeBytes: async () => 1e12, voiceToSpeak: async (wanted: string) => (wanted === 'Daniel' ? wanted : 'Samantha') } as unknown as ListenDeps;
    expect((await listenTo('p1', 'Hello.', deps, asked)).ok).toBe(true);
    expect(speak).toHaveBeenCalledWith('Hello.', expect.objectContaining({ voice: heard }));
  });
});
