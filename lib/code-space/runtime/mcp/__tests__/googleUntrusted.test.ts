/**
 * B3: in a folder that is not trusted, Code has no Google tools, and the Tool servers list says so in one line. Uses a temporary state
 * folder and a temporary project; Tic's settings are replaced, so nothing real is read.
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ google: undefined as Record<string, unknown> | undefined }));
vi.mock('@/lib/tic/store', () => ({ firstTic: async () => ({ id: 'tic-test' }) }));
vi.mock('@/lib/tic/settings', () => ({ readSettings: async () => ({ google: state.google }) }));

import { serverStatuses } from '../serverStatus';

const home = mkdtempSync(path.join(os.tmpdir(), 'codoptic-g-state-'));
const project = mkdtempSync(path.join(os.tmpdir(), 'codoptic-g-project-'));
writeFileSync(path.join(project, 'AGENTS.md'), '# Notes\n');
const noFile = path.join(home, 'no-such-mcp.json');
const previous = process.env.CODOPTIC_STATE_DIR;
process.env.CODOPTIC_STATE_DIR = home;
afterAll(() => {
  if (previous === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = previous;
});

describe('Google in a folder that is not trusted', () => {
  it('Google on for Code: the Tool servers list says it is not used here, in one row', async () => {
    state.google = { on: true, code: true, apps: { gmail: true } };
    const { servers } = await serverStatuses(project, { userFile: noFile });
    const row = servers.find((item) => item.name === 'codoptic-google');
    expect(row?.state).toBe('untrusted_folder');
    expect(row?.reason).toContain('this folder is not trusted yet');
    expect(row?.tools).toEqual([]);
  });

  it('Google off for Code: no row, nothing to say', async () => {
    state.google = { on: true, code: false, apps: { gmail: true } };
    const { servers } = await serverStatuses(project, { userFile: noFile });
    expect(servers.find((item) => item.name === 'codoptic-google')).toBeUndefined();
  });
});
