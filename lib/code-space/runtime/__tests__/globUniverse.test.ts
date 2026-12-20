import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { invalidateRepositoryFileCache } from '../repoMap';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';

// QA pass 2 search F4: `search_text` found assets/logo.svg but `glob **/*.svg` found nothing, because glob matched only the
// file types in the context list. Claude Code's Glob matches every file that is not ignored, so a pattern the user names
// should reach any non-ignored, non-secret file. The context list stays the default for the repo map and the index.

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-glob-'));
  invalidateRepositoryFileCache();
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function ctx(): CodeAgentContext {
  return {
    root, runId: 'run-glob', projectId: 'p', sessionId: 's', autonomy: 'auto_safe_tools', emit: () => {}, emitRuntime: async () => {},
    ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
    registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
  };
}
const glob = async (pattern: string) => (await new ToolExecutor().execute({ id: `g-${pattern}`, name: 'glob', input: { pattern } }, ctx())).content;

describe('glob matches every file that is not ignored (search F4)', () => {
  it('finds an svg, a png, a lock file and a file with no extension', async () => {
    await mkdir(path.join(root, 'assets'), { recursive: true });
    await writeFile(path.join(root, 'assets', 'logo.svg'), '<svg/>');
    await writeFile(path.join(root, 'assets', 'photo.png'), 'x');
    await writeFile(path.join(root, 'yarn.lock'), 'x');
    await writeFile(path.join(root, 'LICENSE'), 'x');
    expect(await glob('**/*.svg')).toContain('assets/logo.svg');
    expect(await glob('**/*.png')).toContain('assets/photo.png');
    expect(await glob('*.lock')).toContain('yarn.lock');
    expect(await glob('LICENSE')).toContain('LICENSE');
  });

  it('still skips node_modules, build output and secret files', async () => {
    await mkdir(path.join(root, 'node_modules', 'pkg'), { recursive: true });
    await writeFile(path.join(root, 'node_modules', 'pkg', 'a.svg'), 'x');
    await mkdir(path.join(root, 'dist'), { recursive: true });
    await writeFile(path.join(root, 'dist', 'b.svg'), 'x');
    await writeFile(path.join(root, '.env'), 'SECRET=1');
    await writeFile(path.join(root, 'id_rsa'), 'x');
    expect(await glob('**/*.svg')).toMatch(/No files match/);
    expect(await glob('.env')).toMatch(/No files match/);
    expect(await glob('id_rsa')).toMatch(/No files match/);
  });

  it('skips what .gitignore names', async () => {
    execFileSync('git', ['init', '-q'], { cwd: root });
    await writeFile(path.join(root, '.gitignore'), 'generated/\n');
    await mkdir(path.join(root, 'generated'), { recursive: true });
    await writeFile(path.join(root, 'generated', 'c.svg'), 'x');
    await writeFile(path.join(root, 'kept.svg'), 'x');
    const out = await glob('**/*.svg');
    expect(out).toContain('kept.svg');
    expect(out).not.toContain('generated/c.svg');
  });
});
