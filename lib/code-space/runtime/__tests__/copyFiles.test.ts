import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ToolCall } from '@/lib/agent/providers';
import type { AutonomyLevel } from '@/lib/code-space/domain';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { storeAttachments } from '@/lib/remote/attachments';
import { resetPendingApprovals } from '../pendingToolApproval';

// Asked to use an attached photo as a wallpaper, the agent wrote "a JPEG" as text three times.

let tmpDir: string;

beforeEach(async () => {
  // Inside the repo: the edit tools refuse writes under /var (temp folders on macOS).
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-copy-'));
  resetPendingApprovals();
  process.env.CODOPTIC_STATE_DIR = await mkdtemp(path.join(os.tmpdir(), 'codoptic-copy-'));
});

afterEach(async () => {
  resetPendingApprovals();
  await rm(tmpDir, { recursive: true, force: true });
  delete process.env.CODOPTIC_STATE_DIR;
});

function makeContext(autonomy: AutonomyLevel, signal?: AbortSignal): CodeAgentContext {
  return {
    root: tmpDir,
    runId: 'run-protected',
    projectId: 'proj-protected',
    sessionId: 'sess-protected',
    autonomy,
    emit: () => {},
    emitRuntime: async () => {},
    ledger: new Map(),
    proposedFiles: new Set(),
    proposedLedger: new Map(),
    editFailures: new Map(),
    readFiles: new Set(),
    artifacts: new Map(),
    checkpoints: [],
    registry: createDefaultToolRegistry(),
    permission: new PermissionManager(),
    terminal: new TerminalRunner(),
    signal,
  };
}

const send = (files: Array<Record<string, unknown>>, ctx = makeContext('auto_safe_tools')) =>
  new ToolExecutor().execute({ id: 'c1', name: 'create_files', input: { files: files.map((file) => ({ content: '', reason: 'test', ...file })) } } as ToolCall, ctx);
const photo = Buffer.from([0xff, 0xd8, 0xff, 0x00, 0xfe, 0x80, 0x0a]);
const attach = async () => (await storeAttachments([{ name: 'picture-1.jpg', kind: 'picture', bytes: photo }]))[0]!.path;

describe('files that are not text', () => {
  it('copies an attached picture unchanged, beside text files of the same call', async () => {
    const result = await send([{ path: 'public/wall/a.jpg', copyFrom: await attach() }, { path: 'src/walls.ts', content: 'export const walls = 1;\n' }]);
    expect(result.isError).not.toBe(true);
    expect((await readFile(path.join(tmpDir, 'public/wall/a.jpg'))).equals(photo)).toBe(true);
    expect(await readFile(path.join(tmpDir, 'src/walls.ts'), 'utf8')).toContain('walls');
  });

  it('refuses a picture sent as words, and says how to copy one', async () => {
    const result = await send([{ path: 'public/a.jpg', content: 'JPEG data here' }]);
    expect([result.isError, result.recoverable]).toEqual([true, true]);
    expect(result.content).toContain('copyFrom');
    expect(existsSync(path.join(tmpDir, 'public/a.jpg'))).toBe(false);
  });

  it('never replaces a file it did not copy, but may replace its own', async () => {
    await writeFile(path.join(tmpDir, 'logo.png'), 'theirs');
    const from = await attach();
    expect((await send([{ path: 'logo.png', copyFrom: from }])).isError).toBe(true);
    expect(await readFile(path.join(tmpDir, 'logo.png'), 'utf8')).toBe('theirs');
    const ctx = makeContext('auto_safe_tools');
    expect((await send([{ path: 'b.png', copyFrom: from }], ctx)).isError).not.toBe(true);
    expect((await send([{ path: 'b.png', copyFrom: 'logo.png' }], ctx)).isError).not.toBe(true);
    expect(await readFile(path.join(tmpDir, 'b.png'), 'utf8')).toBe('theirs');
  });

  it('copies nothing from outside the project and the attachments, no secret, and nothing out of the project', async () => {
    const outside = await mkdtemp(path.join(os.tmpdir(), 'codoptic-outside-'));
    await writeFile(path.join(outside, 'x.png'), 'x');
    await writeFile(path.join(tmpDir, '.env'), 'KEY=1');
    await symlink(outside, path.join(tmpDir, 'out'));
    const from = await attach();
    for (const file of [{ path: 'a.png', copyFrom: path.join(outside, 'x.png') }, { path: 'a.png', copyFrom: 'out/x.png' }, { path: 'a.txt', copyFrom: '.env' }, { path: 'out/y.png', copyFrom: from }, { path: '../y.png', copyFrom: from }, { path: '.git/hooks/pre-commit', copyFrom: from }]) {
      expect([file.path, file.copyFrom, (await send([file], makeContext('full_access_local'))).isError]).toEqual([file.path, file.copyFrom, true]);
    }
    expect(existsSync(path.join(outside, 'y.png'))).toBe(false);
  });

  it('keeps to the files a writer owns, and writes nothing when the run may only suggest', async () => {
    const from = await attach();
    expect((await send([{ path: 'b.png', copyFrom: from }], { ...makeContext('auto_safe_tools'), writeAllowlist: ['a.png'] })).isError).toBe(true);
    expect((await send([{ path: 'a.png', copyFrom: from }], { ...makeContext('auto_safe_tools'), writeAllowlist: ['a.png'] })).isError).not.toBe(true);
    expect((await send([{ path: 'c.png', copyFrom: from }], makeContext('suggest_only'))).isError).toBe(true);
    expect(existsSync(path.join(tmpDir, 'c.png'))).toBe(false);
  });
});
