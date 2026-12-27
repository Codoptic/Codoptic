import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { gh } from '../pullRequests/gh';

// A folder that has been removed must not read as "gh is not installed": the watch stops for that reason and tells the person.
let dir: string;
beforeEach(() => { dir = mkdtempSync(path.join(os.tmpdir(), 'gh-folder-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

describe('gh in a folder that is gone', () => {
  it('reports the folder as the problem, not a missing program', async () => {
    const gone = path.join(dir, 'removed-copy');
    const result = await gh(['pr', 'view', '--json', 'number'], gone);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.kind).toBe('failed');
      expect(result.message).toMatch(/folder/i);
      expect(result.message).not.toMatch(/not installed/);
    }
  });
});
