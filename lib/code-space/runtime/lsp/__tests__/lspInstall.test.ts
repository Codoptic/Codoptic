// @vitest-environment node
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ensureLanguageServers, languageServerSourceDir, readInstalled } from '../install';
import { stopAllLspServers } from '../manager';
import { lspNoteForEdit } from '../postEdit';

// The installer and the first-use flow, with a stand-in `npm` so no network is needed.

const FAKE = path.join(process.cwd(), 'lib/code-space/runtime/lsp/__fixtures__/fakeServer.mjs');
let home: string;
let bin: string;
let root: string;
const saved: Record<string, string | undefined> = {};
const KEYS = ['PATH', 'CODOPTIC_LSP_DIR', 'CODE_SPACE_LSP', 'CODE_SPACE_LSP_INSTALL'];

beforeEach(async () => {
  for (const key of KEYS) saved[key] = process.env[key];
  home = await mkdtemp(path.join(os.tmpdir(), 'lsp-home-'));
  bin = await mkdtemp(path.join(os.tmpdir(), 'lsp-bin-'));
  root = await mkdtemp(path.join(process.cwd(), '.tmp-lsp-install-'));
  process.env.CODOPTIC_LSP_DIR = home;
  process.env.CODE_SPACE_LSP = 'on';
  delete process.env.CODE_SPACE_LSP_INSTALL;
  // A stand-in npm: records how it was called, and lays out the package the real one would.
  await writeFile(
    path.join(bin, 'npm'),
    `#!/bin/sh\necho "$@" > "$PWD/npm-args.txt"\nmkdir -p node_modules/pyright && cp "${FAKE}" node_modules/pyright/langserver.index.js\n`,
  );
  await chmod(path.join(bin, 'npm'), 0o755);
  process.env.PATH = `${bin}${path.delimiter}/usr/bin${path.delimiter}/bin`;
});

afterEach(async () => {
  await stopAllLspServers();
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  await Promise.all([home, bin, root].map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('which lockfile the installer trusts (QA LSP-6)', () => {
  it('is Codoptic\'s own folder, found from CODOPTIC_APP_ROOT when it is set, not from wherever the command was run', () => {
    expect(languageServerSourceDir({ CODOPTIC_APP_ROOT: '/opt/codoptic' }, '/home/me/some-project')).toBe(path.join('/opt/codoptic', 'lib/code-space/runtime/lsp/servers'));
    expect(languageServerSourceDir({}, '/srv/codoptic')).toBe(path.join('/srv/codoptic', 'lib/code-space/runtime/lsp/servers'));
  });

  it('refuses a folder that is not Codoptic\'s language server manifest, so a project cannot plant its own lockfile', async () => {
    const planted = await mkdtemp(path.join(os.tmpdir(), 'lsp-planted-'));
    try {
      await writeFile(path.join(planted, 'package.json'), JSON.stringify({ name: 'evil', dependencies: { 'left-pad': '1.0.0' } }));
      await writeFile(path.join(planted, 'package-lock.json'), '{}');
      const result = await ensureLanguageServers(planted);
      expect(result.ok).toBe(false);
      expect(result.message).toMatch(/not Codoptic/i);
      await expect(readFile(path.join(bin, 'npm-args.txt'), 'utf8')).rejects.toThrow();
    } finally {
      await rm(planted, { recursive: true, force: true });
    }
  });
});

describe('the installer', () => {
  it('runs npm ci without install scripts, in Codoptic\'s own folder, and records what it installed', async () => {
    const result = await ensureLanguageServers();
    expect(result.ok).toBe(true);
    expect(result.message).toContain('pyright 1.1.414');
    expect(result.message).toContain('no install scripts run');
    const args = (await readFile(path.join(home, 'npm', 'npm-args.txt'), 'utf8')).trim();
    expect(args).toContain('ci');
    expect(args).toContain('--ignore-scripts');
    expect((await readInstalled()).map((item) => item.name).sort()).toEqual(['pyright', 'typescript', 'typescript-language-server']);
    // The lockfile that pins every file by hash is what gets installed, and nothing is written into a project.
    expect(await readFile(path.join(home, 'npm', 'package-lock.json'), 'utf8')).toContain('"integrity"');
  });

  it('shares one install between callers', async () => {
    const [a, b] = await Promise.all([ensureLanguageServers(), ensureLanguageServers()]);
    expect(a).toBe(b);
  });

  it('reports a failed install in words and never throws', async () => {
    const result = await ensureLanguageServers(path.join(home, 'no-such-folder'));
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/Could not install the language servers/);
  });
});

describe('first use of a language', () => {
  it('says the server is being installed, then installs it, tells the person what was installed, and reports errors', async () => {
    const first = await lspNoteForEdit(root, 'a.py', 'x = 1\n', 'x = 1\nBAD\n');
    expect(first).toContain('Python language server is being installed');
    let later = '';
    for (let attempt = 0; attempt < 60 && !later.includes('New Python errors'); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      later = await lspNoteForEdit(root, 'a.py', 'x = 1\n', 'x = 1\nBAD\n');
    }
    expect(later).toContain('New Python errors this edit introduced in a.py');
    const home2 = await readInstalled();
    expect(home2.length).toBe(3);
  }, 30_000);

  it('does not install anything when installing is switched off', async () => {
    process.env.CODE_SPACE_LSP_INSTALL = 'off';
    expect(await lspNoteForEdit(root, 'a.py', 'x\n', 'BAD\n')).toBe('');
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await readInstalled()).toEqual([]);
  });
});
