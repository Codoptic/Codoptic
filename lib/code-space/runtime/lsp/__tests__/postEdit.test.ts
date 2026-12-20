// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { formatLspIssues, lspNoteForEdit, newErrors, resetLspPostEdit, setLspPostEditTimingForTests } from '../postEdit';
import { stopAllLspServers } from '../manager';
import { LSP_SERVERS, diagnosticsWanted, lspEnabled, lspInstallEnabled, resolveLaunch, setLspServersForTests, specForFile, type LspServerSpec } from '../servers';

// Parity build, language servers: after an edit, the errors the edit introduced are added to the tool result.

const FAKE = path.join(__dirname, '..', '__fixtures__', 'fakeServer.mjs');

function fakeSpec(overrides: Partial<LspServerSpec> = {}): LspServerSpec {
  return {
    id: 'fake',
    label: 'Fake',
    extensions: ['.fake'],
    languageIds: { '.fake': 'plaintext' },
    command: process.execPath,
    args: [FAKE],
    ...overrides,
  };
}

let root: string;
const saved = { lsp: process.env.CODE_SPACE_LSP, install: process.env.CODE_SPACE_LSP_INSTALL, path: process.env.PATH };

beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-lsp-'));
  process.env.CODE_SPACE_LSP = 'on';
  process.env.CODE_SPACE_LSP_INSTALL = 'off';
  setLspServersForTests([fakeSpec()]);
});

afterEach(async () => {
  await stopAllLspServers();
  setLspServersForTests();
  resetLspPostEdit();
  for (const [name, value] of [['CODE_SPACE_LSP', saved.lsp], ['CODE_SPACE_LSP_INSTALL', saved.install], ['PATH', saved.path]] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await rm(root, { recursive: true, force: true });
});

describe('what counts as new', () => {
  const err = (message: string, code?: string) => ({ line: 1, column: 1, severity: 'error' as const, message, ...(code ? { code } : {}) });

  it('reports only errors that were not there before, matching by code and message, with multiplicity', () => {
    const before = [err('a', 'E1'), err('b', 'E2'), err('b', 'E2')];
    const after = [err('a', 'E1'), err('b', 'E2'), err('b', 'E2'), err('b', 'E2'), err('c', 'E3')];
    expect(newErrors(before, after).map((item) => item.message)).toEqual(['b', 'c']);
  });

  it('ignores warnings and hints, before and after', () => {
    expect(newErrors([], [{ line: 1, column: 1, severity: 'warning', message: 'w' }, { line: 1, column: 1, severity: 'hint', message: 'h' }])).toEqual([]);
  });

  it('formats at most five issues and counts the rest', () => {
    const many = Array.from({ length: 8 }, (_, index) => ({ line: index + 1, column: 2, severity: 'error' as const, message: `m${index}`, code: 'X', source: 'fake' }));
    const text = formatLspIssues('src/a.fake', 'Fake', many);
    expect(text).toContain('New Fake errors this edit introduced in src/a.fake');
    expect(text.match(/^- src\/a\.fake:/gm)).toHaveLength(5);
    expect(text).toContain('and 3 more');
    expect(formatLspIssues('src/a.fake', 'Fake', [])).toBe('');
  });
});

describe('the note added to an edit', () => {
  it('names the errors an edit introduced, and nothing for errors that were already there', async () => {
    const note = await lspNoteForEdit(root, 'a.fake', 'one BAD\nfine', 'one BAD\nfine\nanother BAD');
    expect(note).toContain('a.fake:3:9');
    expect(note).toContain('BAD is not allowed');
    expect(note.match(/^- a\.fake:/gm)).toHaveLength(1);
  });

  it('says nothing when an edit fixes the errors', async () => {
    expect(await lspNoteForEdit(root, 'a.fake', 'BAD', 'good')).toBe('');
  });

  it('treats a new file (no text before) as all new', async () => {
    const note = await lspNoteForEdit(root, 'new.fake', undefined, 'BAD');
    expect(note).toContain('new.fake:1:1');
  });

  it('adds nothing for a file type no server handles, or when the feature is off', async () => {
    expect(await lspNoteForEdit(root, 'a.unknown', 'x', 'BAD')).toBe('');
    process.env.CODE_SPACE_LSP = 'off';
    expect(await lspNoteForEdit(root, 'a.fake', 'x', 'BAD')).toBe('');
  });

  it('adds nothing for a server that is not installed, and never throws', async () => {
    setLspServersForTests([fakeSpec({ command: 'definitely-not-a-real-language-server', args: [] })]);
    process.env.PATH = '';
    await expect(lspNoteForEdit(root, 'a.fake', 'x', 'BAD')).resolves.toBe('');
  });

  it('does not repeat diagnostics the TypeScript check already owns', () => {
    setLspServersForTests();
    const real = specForFile('x.ts');
    expect(real?.id).toBe('typescript');
    expect(diagnosticsWanted(real!, 'x.ts')).toBe(false);
    expect(diagnosticsWanted(real!, 'x.js')).toBe(true);
  });

  it('starts nothing for a TypeScript edit: the in-process check owns those files', async () => {
    setLspServersForTests();
    process.env.PATH = '';
    expect(await lspNoteForEdit(root, 'src/a.ts', 'const a = 1', 'const a: number = "x"')).toBe('');
  });

  // A JavaScript edit does consult a server: Codoptic's own pinned TypeScript runs from node_modules whatever PATH says, and the
  // check waits for it to settle. That took 4.8 s alone and passed the 5 s default only by luck, so it gets the time it needs.
  it('a JavaScript edit consults the pinned server and adds no note for a harmless change', async () => {
    setLspServersForTests();
    process.env.PATH = '';
    expect(await lspNoteForEdit(root, 'src/a.js', 'a', 'b')).toBe('');
  }, 30_000);

  it('says nothing when the server is too slow to settle, instead of claiming the file is clean', async () => {
    setLspServersForTests([fakeSpec({ args: [FAKE, '--delay=6000'] })]);
    expect(await lspNoteForEdit(root, 'slow.fake', undefined, 'BAD')).toBe('');
  }, 20_000);
});

describe('a server that is slow for a while (QA LSP-3)', () => {
  afterEach(() => setLspPostEditTimingForTests());

  it('pauses after three slow checks, says so once, and checks again after the pause, so one slow project does not mute a language for good', async () => {
    setLspPostEditTimingForTests({ waitMs: 150, cooldownMs: 700 });
    setLspServersForTests([fakeSpec({ args: [FAKE, '--delay=900'] })]);
    for (let i = 0; i < 3; i += 1) expect(await lspNoteForEdit(root, 'slow.fake', undefined, 'BAD'), `slow check ${i + 1}`).toBe('');
    const paused = await lspNoteForEdit(root, 'slow.fake', undefined, 'BAD');
    expect(paused).toMatch(/paused/i);
    expect(paused).toMatch(/not a clean check|does not mean/i);
    expect(await lspNoteForEdit(root, 'slow.fake', undefined, 'BAD')).toBe('');

    // The server recovers, and after the pause an edit with a real error is reported again.
    await stopAllLspServers();
    setLspServersForTests([fakeSpec()]);
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(await lspNoteForEdit(root, 'slow.fake', 'fine', 'BAD')).toMatch(/BAD is not allowed/);
  }, 20_000);

  it('is kept per project: a slow project does not pause the same language in another', async () => {
    setLspPostEditTimingForTests({ waitMs: 150, cooldownMs: 60_000 });
    setLspServersForTests([fakeSpec({ args: [FAKE, '--delay=900'] })]);
    for (let i = 0; i < 3; i += 1) await lspNoteForEdit(root, 'slow.fake', undefined, 'BAD');
    expect(await lspNoteForEdit(root, 'slow.fake', undefined, 'BAD')).toMatch(/paused/i);
    const other = await mkdtemp(path.join(process.cwd(), '.tmp-lsp-other-'));
    try {
      await stopAllLspServers();
      setLspServersForTests([fakeSpec()]);
      expect(await lspNoteForEdit(other, 'a.fake', 'fine', 'BAD')).toMatch(/BAD is not allowed/);
    } finally {
      await rm(other, { recursive: true, force: true });
    }
  }, 20_000);
});

describe('switches', () => {
  it('is off under the test runner unless asked for, and each switch reads its own variable', () => {
    expect(lspEnabled({ VITEST: '1' })).toBe(false);
    expect(lspEnabled({ VITEST: '1', CODE_SPACE_LSP: 'on' })).toBe(true);
    expect(lspEnabled({})).toBe(true);
    expect(lspEnabled({ CODE_SPACE_LSP: 'off' })).toBe(false);
    expect(lspInstallEnabled({})).toBe(true);
    expect(lspInstallEnabled({ CODE_SPACE_LSP_INSTALL: 'off' })).toBe(false);
  });
});

describe('servers that could run the project\'s own code', () => {
  it('starts rust-analyzer with build scripts, proc macros and check-on-save off', async () => {
    const rust = LSP_SERVERS.find((spec) => spec.id === 'rust')!;
    expect(rust.initializationOptions).toEqual({ cargo: { buildScripts: { enable: false } }, procMacro: { enable: false }, checkOnSave: false });
    // Found on PATH, the options travel with the launch.
    const bin = await mkdtemp(path.join(process.cwd(), '.tmp-lsp-bin-'));
    try {
      const fake = path.join(bin, 'rust-analyzer');
      await (await import('node:fs/promises')).writeFile(fake, '#!/bin/sh\n', { mode: 0o755 });
      const launch = await resolveLaunch({ ...rust, command: fake });
      expect(launch?.initializationOptions).toEqual(rust.initializationOptions);
    } finally {
      await rm(bin, { recursive: true, force: true });
    }
  });

  it('never resolves a server from the project\'s own node_modules', async () => {
    const spec = LSP_SERVERS.find((item) => item.id === 'python')!;
    const bin = await mkdtemp(path.join(process.cwd(), '.tmp-lsp-proj-'));
    try {
      const fs = await import('node:fs/promises');
      await fs.mkdir(path.join(bin, 'node_modules', '.bin'), { recursive: true });
      await fs.writeFile(path.join(bin, 'node_modules', '.bin', 'pyright-langserver'), '#!/bin/sh\n', { mode: 0o755 });
      process.env.PATH = '/usr/bin:/bin';
      process.env.CODOPTIC_LSP_DIR = path.join(bin, 'empty-home');
      expect(await resolveLaunch(spec)).toBeNull();
    } finally {
      delete process.env.CODOPTIC_LSP_DIR;
      await rm(bin, { recursive: true, force: true });
    }
  });
});
