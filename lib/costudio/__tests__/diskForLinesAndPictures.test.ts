import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { LOW_SPACE_WORDS } from '../freeSpace';
import { listenTo, type ListenDeps } from '../listen';
import { posterFile } from '../poster';
import { project, shot } from './fixtures';
import type { Take } from '../types';

const GB = 1024 * 1024 * 1024;

describe('a full disk stops a voice line and a start picture in words, and the film is not changed', () => {
  it('refuses a voice line before any voice is made or stored', async () => {
    const film = project({ id: 'f1', shots: [] });
    let spoke = 0;
    const deps: ListenDeps = {
      readProject: async () => film,
      storeAsset: async () => ({ ok: false, reason: 'should not be stored' }),
      speak: async () => {
        spoke++;
        return { file: '/nowhere', seconds: 1, words: [] } as never;
      },
      workDir: () => path.join(os.tmpdir(), 'codoptic-no-such-work'),
      freeBytes: async () => 1024 * 1024,
    };
    const result = await listenTo('f1', 'Hello there.', deps);
    expect(result).toEqual({ ok: false, why: 'failed', error: LOW_SPACE_WORDS });
    expect(spoke).toBe(0);
  });

  it('makes a voice line when there is room', async () => {
    const film = project({ id: 'f1', shots: [] });
    const deps: ListenDeps = {
      readProject: async () => film,
      storeAsset: async () => ({ ok: true, hash: 'h1', ext: 'wav', mime: 'audio/wav', kind: 'sound', size: 1 }) as never,
      speak: async () => ({ file: '/nonexistent-voice-file.wav', seconds: 1, words: [] }) as never,
      workDir: () => path.join(os.tmpdir(), 'codoptic-no-such-work'),
      freeBytes: async () => 5 * GB,
    };
    const result = await listenTo('f1', 'Hello there.', deps);
    // The room check passes; the fake voice file is then missing, which is reported as a failed line, not as a full disk.
    expect(result.ok).toBe(false);
    expect(result).not.toEqual({ ok: false, why: 'failed', error: LOW_SPACE_WORDS });
  });

  it('refuses a clip start picture before a frame is written, and makes none when the disk is full', async () => {
    const take: Take = { id: 'c1', kind: 'clip', asset: 'clipasset', mime: 'video/mp4', width: 1280, height: 720, seconds: 3, trimFrom: 0, by: 'upload', prompt: 'x', costCents: 0, at: 1 };
    const film = project({ id: 'f1', shots: [shot('s1', { takes: [take], clip: 'c1' })], poster: { shot: 's1', at: 1 } });
    const workDir = path.join(os.tmpdir(), `codoptic-poster-${Date.now().toString(36)}`);
    await expect(posterFile(film, () => '/nonexistent-clip.mp4', workDir, { freeBytes: async () => 1024 * 1024 })).rejects.toThrow(LOW_SPACE_WORDS);
    await expect(fs.stat(path.join(workDir, 'posters'))).rejects.toThrow();
  });
});
