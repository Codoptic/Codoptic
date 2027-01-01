import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { FilmJobError, renderFilm } from '../film';
import { FILM_NEEDS_BYTES, LOW_SPACE_WORDS, freeBytesAt, lowSpaceWordsFor, setFreeBytesForTests } from '../freeSpace';

const GB = 1024 * 1024 * 1024;

describe('room on the disk before a film or a clip', () => {
  it('refuses in plain words when there is less room than the job needs, and lets it on when the room is unknown', () => {
    expect(lowSpaceWordsFor(2 * GB, FILM_NEEDS_BYTES)).toBe(LOW_SPACE_WORDS);
    expect(lowSpaceWordsFor(5 * GB, FILM_NEEDS_BYTES)).toBeNull();
    expect(lowSpaceWordsFor(null, FILM_NEEDS_BYTES)).toBeNull();
  });

  it('reads the free room of the nearest folder that exists', async () => {
    // The one test of the real disk: the set-up gives every other test a fixed amount.
    setFreeBytesForTests(null);
    const free = await freeBytesAt(path.join(os.tmpdir(), 'codoptic-not-there', 'a', 'b'));
    expect(free).not.toBeNull();
    expect(free!).toBeGreaterThan(0);
  });

  it('refuses a film before any file is written, and keeps the last film', async () => {
    const workDir = path.join(os.tmpdir(), `codoptic-space-${Date.now().toString(36)}`, 'film');
    const error = await renderFilm({ project: {} as never, format: '16:9', draft: true, assetPath: () => null, workDir }, { freeBytes: async () => 1 * GB }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(FilmJobError);
    expect((error as FilmJobError).message).toBe(LOW_SPACE_WORDS);
    expect(existsSync(workDir)).toBe(false);
  });
});
