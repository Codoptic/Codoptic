import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// QA pass 3 X5: `codoptic exec` would not start from another folder, because tsx found tsconfig.json (and its `@/` alias) from the cwd.

describe('bin/codoptic.mjs', () => {
  it('starts from a folder that has no tsconfig of Codoptic', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'codoptic-launch-'));
    try {
      const result = spawnSync(process.execPath, [path.join(process.cwd(), 'bin', 'codoptic.mjs'), '--help'], { cwd: dir, encoding: 'utf8', timeout: 60_000 });
      expect(result.stderr).not.toMatch(/Cannot find module/);
      expect(result.stdout).toMatch(/Usage: codoptic exec/);
      expect(result.status).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 90_000);
});
