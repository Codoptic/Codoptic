import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PermissionManager } from '../../permissionManager';
import { TerminalRunner } from '../../terminalRunner';
import { ToolExecutor, type CodeAgentContext } from '../../toolExecutor';
import { createDefaultToolRegistry } from '../../toolRegistry';
import { CODE_MODE_TOOL_SPECS, ASK_MODE_TOOL_SPECS, CODE_CORE_TOOL_NAMES } from '../../tools/specs';
import { stopAllLspServers } from '../manager';
import { setLspServersForTests } from '../servers';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';

// The `lsp` tool: definition, references, hover and symbols through the same server the edit note uses.

const FAKE = path.join(process.cwd(), 'lib/code-space/runtime/lsp/__fixtures__/fakeServer.mjs');
let root: string;
const saved = process.env.CODE_SPACE_LSP;

function context(): CodeAgentContext {
  return {
    root,
    runId: 'run-lsp-tool',
    projectId: 'proj',
    sessionId: 'sess',
    autonomy: 'suggest_only',
    emit: (_event: AgentSSEEvent) => undefined,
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
  };
}

const run = (input: Record<string, unknown>) => new ToolExecutor().execute({ id: `l-${Math.random()}`, name: 'lsp', input }, context());

beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-lsp-tool-'));
  process.env.CODE_SPACE_LSP = 'on';
  setLspServersForTests([{ id: 'fake', label: 'Fake', extensions: ['.fake'], languageIds: { '.fake': 'plaintext' }, command: process.execPath, args: [FAKE] }]);
  await writeFile(path.join(root, 'a.fake'), 'line one\nline two\n  here it is\nline four\nline five\n');
  await writeFile(path.join(root, '.env'), 'TOKEN=secret\n');
});

afterEach(async () => {
  await stopAllLspServers();
  setLspServersForTests();
  if (saved === undefined) delete process.env.CODE_SPACE_LSP;
  else process.env.CODE_SPACE_LSP = saved;
  await rm(root, { recursive: true, force: true });
});

describe('the lsp tool', () => {
  it('is available without asking, offered in ask mode, and loaded on demand rather than in the core set', () => {
    expect(createDefaultToolRegistry().get('lsp')?.permission).toBe('auto');
    expect(ASK_MODE_TOOL_SPECS.some((spec) => spec.name === 'lsp')).toBe(true);
    expect(CODE_MODE_TOOL_SPECS.some((spec) => spec.name === 'lsp')).toBe(true);
    expect(CODE_CORE_TOOL_NAMES).not.toContain('lsp');
  });

  it('finds a definition and shows the line it is on', async () => {
    const result = await run({ operation: 'definition', path: 'a.fake', line: 1, column: 1 });
    expect(result.isError).toBeFalsy();
    expect(result.content).toBe('a.fake:3:2  here it is');
  });

  it('finds the position of a symbol by name when no line is given', async () => {
    await writeFile(path.join(root, 'b.fake'), 'const alpha = 1;\nfunction total() {\n  return alpha;\n}\n');
    const byName = await run({ operation: 'definition', path: 'a.fake', symbol: 'line' });
    expect(byName.isError).toBeFalsy();
    expect(byName.content).toMatch(/^line is at a\.fake:1:1 \(also named on lines 2, 4, 5\)\./);
    expect(byName.content).toContain('a.fake:3:2  here it is');
    const missing = await run({ operation: 'definition', path: 'b.fake', symbol: 'nowhere' });
    expect(missing.isError).toBe(true);
    expect(missing.content).toMatch(/nowhere is not named in b\.fake/);
  });

  it('lists references, hover text and symbols', async () => {
    const references = await run({ operation: 'references', path: 'a.fake', line: 1, column: 1 });
    expect(references.content).toContain('a.fake:1:1  line one');
    expect(references.content).toContain('a.fake:5:3  line five');
    expect((await run({ operation: 'hover', path: 'a.fake', line: 1, column: 1 })).content).toContain('function fake(): void');
    expect((await run({ operation: 'symbols', path: 'a.fake' })).content).toBe('a.fake:1:10 function fake');
  });

  it('asks for what is missing instead of guessing', async () => {
    expect((await run({ operation: 'definition', path: 'a.fake' })).content).toMatch(/requires "symbol" or "line"/);
    expect((await run({ operation: 'rename', path: 'a.fake', line: 1 })).content).toMatch(/one of definition, references, hover, symbols/);
    expect((await run({ operation: 'hover' })).content).toMatch(/requires "path"/);
    expect((await run({ operation: 'hover', path: 'missing.fake', line: 1 })).isError).toBe(true);
  });

  it('refuses a file that holds secrets, as read_file does', async () => {
    const result = await run({ operation: 'hover', path: '.env', line: 1 });
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/holds secrets/);
  });

  it('says so, and points at the other tools, when no server handles the file type or servers are off', async () => {
    await writeFile(path.join(root, 'notes.txt'), 'hi\n');
    expect((await run({ operation: 'hover', path: 'notes.txt', line: 1 })).content).toMatch(/No language server is configured/);
    process.env.CODE_SPACE_LSP = 'off';
    expect((await run({ operation: 'hover', path: 'a.fake', line: 1 })).content).toMatch(/switched off/);
  });
});

describe('locateSymbol', () => {
  it('prefers the declaration, and gives the column of the name in it', async () => {
    const { locateSymbol } = await import('../../tools/lspTools');
    const text = 'const alpha = 1;\nfunction total() {\n  return alpha;\n}\n';
    expect(locateSymbol(text, 'alpha')).toEqual({ line: 1, column: 7, lines: [1, 3] });
    expect(locateSymbol(text, 'total')).toEqual({ line: 2, column: 10, lines: [2] });
  });

  it('falls back to the first whole-word use, and refuses text that is not a name', async () => {
    const { locateSymbol } = await import('../../tools/lspTools');
    expect(locateSymbol('  x = count + 1\ncounter = 2\n', 'count')).toEqual({ line: 1, column: 7, lines: [1] });
    expect(locateSymbol('a.b()', 'a.b')).toBeNull();
  });
});
