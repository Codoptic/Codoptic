import { mkdtemp, realpath, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ToolCall } from '@/lib/agent/providers';
import { acceptExtraDir, mergeExtraDirs } from '../extraDirs';
import { locateToolFile, safeReadTextFile } from '../repoMap';
import { saveExtraDirs } from '../sessionExtraDirs';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';

let project: string;
let extra: string;

beforeEach(async () => {
  project = await mkdtemp(path.join(os.tmpdir(), 'extra-proj-'));
  extra = await mkdtemp(path.join(os.tmpdir(), 'extra-dir-'));
  await writeFile(path.join(extra, 'note.md'), 'from the other folder\n', 'utf8');
});

afterEach(async () => {
  await rm(project, { recursive: true, force: true });
  await rm(extra, { recursive: true, force: true });
});

describe('folders added with /add-dir', () => {
  it('accepts a real folder and refuses the project itself', async () => {
    expect(await acceptExtraDir(project, extra)).toEqual({ ok: true, path: await realpath(extra) });
    expect((await acceptExtraDir(project, project)).ok).toBe(false);
    expect((await acceptExtraDir(project, path.join(extra, 'missing'))).ok).toBe(false);
  });

  it('lets a tool name a file in an added folder by its absolute path', async () => {
    const file = path.join(extra, 'note.md');
    const place = locateToolFile(project, [extra], file);
    expect(place?.key).toBe(path.join(await realpath(extra), 'note.md'));
    expect(await safeReadTextFile(project, file, [extra])).toBe('from the other folder\n');
    expect(locateToolFile(project, [extra], path.join(os.tmpdir(), 'nope.md'))).toBeNull();
    expect(await safeReadTextFile(project, file)).toBeNull();
  });

  it('keeps at most eight folders, without repeats', () => {
    const dirs = Array.from({ length: 10 }, (_, i) => `/tmp/d${i}`);
    expect(mergeExtraDirs(dirs.slice(0, 3), dirs)).toHaveLength(8);
    expect(mergeExtraDirs(['/tmp/a'], ['/tmp/a', '/tmp/b'])).toEqual(['/tmp/a', '/tmp/b']);
  });

  it('lets glob and list_files name files in an added folder by absolute path', async () => {
    const extraReal = await realpath(extra);
    const ctx = toolCtx(project, [extraReal]);
    const globbed = await new ToolExecutor().execute({ id: 'g1', name: 'glob', input: { pattern: '*.md' } } as ToolCall, ctx);
    expect(globbed.content).toContain(path.join(extraReal, 'note.md'));
    const listed = await new ToolExecutor().execute({ id: 'l1', name: 'list_files', input: { path: extraReal } } as ToolCall, ctx);
    expect(listed.content).toContain(path.join(extraReal, 'note.md'));
  });

  it('picks up a folder added while the run is going', async () => {
    const state = await mkdtemp(path.join(os.tmpdir(), 'extra-state-'));
    const previous = process.env.CODOPTIC_STATE_DIR;
    process.env.CODOPTIC_STATE_DIR = state;
    try {
      const extraReal = await realpath(extra);
      await saveExtraDirs('s-live', project, [extraReal]);
      const ctx = toolCtx(project);
      ctx.sessionId = 's-live';
      const globbed = await new ToolExecutor().execute({ id: 'g2', name: 'glob', input: { pattern: '*.md' } } as ToolCall, ctx);
      expect(globbed.content).toContain(path.join(extraReal, 'note.md'));
    } finally {
      if (previous === undefined) delete process.env.CODOPTIC_STATE_DIR;
      else process.env.CODOPTIC_STATE_DIR = previous;
      await rm(state, { recursive: true, force: true });
    }
  });
});

function toolCtx(root: string, extraDirs?: string[]): CodeAgentContext {
  return {
    root, extraDirs, runId: 'run-extra', projectId: 'p', sessionId: 's', autonomy: 'auto_safe_tools', emit: () => {}, emitRuntime: async () => {},
    ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
    registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
  };
}
