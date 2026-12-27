import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startRunMcp } from '../mcp/runtime';

// Audit F10: a broken configuration file gave a run no servers and the run never said why. The findings must come back to the run.
let dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
  dirs = [];
});

describe('configuration findings reach the run (audit F10)', () => {
  it('returns a finding for an unreadable project mcp.json and no server from it', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'mcp-findings-'));
    dirs.push(root);
    await mkdir(path.join(root, '.codoptic'), { recursive: true });
    await writeFile(path.join(root, 'mcp.json'), '{ this is not json');
    const userFile = path.join(root, 'no-user-mcp.json');
    const run = await startRunMcp(root, false, userFile, { tokenStore: undefined });
    expect(run.findings.some((finding) => finding.startsWith('project mcp.json'))).toBe(true);
    expect(run.servers).toEqual([]);
    await run.manager.close();
  });
});
