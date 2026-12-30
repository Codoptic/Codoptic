// @vitest-environment node
/** A run's pictures: found by run and picture id only, never by a path, and another run's id finds nothing. */
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findRunPicture, recordRunPictures } from '../runPictures';

let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'run-pictures-'));
  process.env.CODOPTIC_STATE_DIR = root;
});
afterEach(() => {
  delete process.env.CODOPTIC_STATE_DIR;
  rmSync(root, { recursive: true, force: true });
});

describe('the pictures a run saved', () => {
  it('finds a picture by its run and its id, and gives back the project and the file it saved', () => {
    const [id] = recordRunPictures('run-abc-123', '/projects/fox', ['images/my fox [v2].png']);
    expect(findRunPicture('run-abc-123', id!)).toEqual({ id, rootPath: '/projects/fox', rel: 'images/my fox [v2].png' });
  });

  it('refuses another run’s picture id, an unknown id, and anything that is not an id', () => {
    const [id] = recordRunPictures('run-abc-123', '/projects/fox', ['a.png']);
    expect(findRunPicture('run-other-456', id!)).toBeNull();
    expect(findRunPicture('run-abc-123', 'ffffffffffffffffffffffff')).toBeNull();
    expect(findRunPicture('run-abc-123', '../../etc/passwd')).toBeNull();
    expect(findRunPicture('run-abc-123', '%2e%2e%2f')).toBeNull();
  });

  it('will not record a run id that could name a folder outside the media folder', () => {
    expect(() => recordRunPictures('../escape', '/projects/fox', ['a.png'])).toThrow('not valid');
  });
});
