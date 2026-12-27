import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PermissionManager } from '../../permissionManager';
import { TerminalRunner } from '../../terminalRunner';
import { ToolExecutor, type CodeAgentContext } from '../../toolExecutor';
import { createDefaultToolRegistry } from '../../toolRegistry';
import { applyTextEdits } from '../../tools/lspTools';
import { workspaceEditFiles } from '../client';
import { stopAllLspServers } from '../manager';
import { setLspServersForTests } from '../servers';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';

// The lsp tool's rename (a plan, applied only when asked), callers, implementations and workspace_symbols, through a real
// server process (__fixtures__/fakeServer.mjs), which answers from the open text.

const FAKE = path.join(process.cwd(), 'lib/code-space/runtime/lsp/__fixtures__/fakeServer.mjs');
let root: string;
const saved = process.env.CODE_SPACE_LSP;
const SOURCE = 'function fake() {}\nfake();\nexport const x = 1;\n';

function context(autonomy: CodeAgentContext['autonomy'] = 'full_access_local'): CodeAgentContext {
  return {
    root,
    runId: 'run-lsp-rename',
    projectId: 'proj',
    sessionId: 'sess',
    autonomy,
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
  } as CodeAgentContext;
}

const lsp = (input: Record<string, unknown>, ctx: CodeAgentContext) => new ToolExecutor().execute({ id: `l-${Math.random()}`, name: 'lsp', input }, ctx);

beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-lsp-rename-'));
  await writeFile(path.join(root, 'a.fake'), SOURCE);
  process.env.CODE_SPACE_LSP = 'on';
  setLspServersForTests([{ id: 'fake', label: 'Fake', extensions: ['.fake'], languageIds: { '.fake': 'plaintext' }, command: process.execPath, args: [FAKE] }]);
});

afterEach(async () => {
  await stopAllLspServers();
  setLspServersForTests();
  if (saved === undefined) delete process.env.CODE_SPACE_LSP;
  else process.env.CODE_SPACE_LSP = saved;
  await rm(root, { recursive: true, force: true });
});

describe('lsp rename', () => {
  it('lists every place a new name would change, and writes nothing until asked', async () => {
    const plan = await lsp({ operation: 'rename', path: 'a.fake', symbol: 'fake', new_name: 'renamed' }, context());
    expect(plan.isError).toBeFalsy();
    expect(plan.content).toContain('Rename to renamed: 2 places in 1 file.');
    expect(plan.content).toContain('a.fake (lines 1, 2)');
    expect(plan.content).toContain('Nothing is written yet');
    expect(await readFile(path.join(root, 'a.fake'), 'utf8')).toBe(SOURCE);
  });

  it('applies the same change through the edit path when asked, to the whole file', async () => {
    const ctx = context();
    const applied = await lsp({ operation: 'rename', path: 'a.fake', symbol: 'fake', new_name: 'renamed', apply: true }, ctx);
    expect(applied.isError).toBeFalsy();
    expect(applied.content).toContain('Rename to renamed: 2 places in 1 file.');
    expect(await readFile(path.join(root, 'a.fake'), 'utf8')).toBe('function renamed() {}\nrenamed();\nexport const x = 1;\n');
    expect(ctx.ledger.has('a.fake')).toBe(true);
  });

  it('under suggest-only autonomy the change is proposed, not written, as any edit is', async () => {
    const applied = await lsp({ operation: 'rename', path: 'a.fake', symbol: 'fake', new_name: 'renamed', apply: true }, context('suggest_only'));
    expect(applied.content).toContain('Proposed');
    expect(await readFile(path.join(root, 'a.fake'), 'utf8')).toBe(SOURCE);
  });

  it('refuses a name that is not an identifier, and a server that does not offer rename', async () => {
    const bad = await lsp({ operation: 'rename', path: 'a.fake', symbol: 'fake', new_name: 'not a name' }, context());
    expect(bad.isError).toBe(true);
    expect(bad.content).toContain('new_name');
    setLspServersForTests([{ id: 'fake', label: 'Fake', extensions: ['.fake'], languageIds: { '.fake': 'plaintext' }, command: process.execPath, args: [FAKE, '--delay=5'], env: { FAKE_MODE: 'bare' } }]);
    await stopAllLspServers();
    const none = await lsp({ operation: 'rename', path: 'a.fake', symbol: 'fake', new_name: 'renamed' }, context());
    expect(none.content).toContain('does not offer rename');
    expect(await readFile(path.join(root, 'a.fake'), 'utf8')).toBe(SOURCE);
  });
});

describe('lsp callers, implementations and workspace symbols', () => {
  it('names who calls the function, and where it is implemented', async () => {
    const callers = await lsp({ operation: 'callers', path: 'a.fake', symbol: 'fake' }, context());
    expect(callers.content).toMatch(/a\.fake:2:1 .*\(in caller\)/);
    const implementations = await lsp({ operation: 'implementations', path: 'a.fake', symbol: 'fake' }, context());
    expect(implementations.content).toContain('a.fake:2:1');
  });

  it('finds symbols across the project by name, the path only choosing the language server', async () => {
    const found = await lsp({ operation: 'workspace_symbols', path: 'a.fake', query: 'fake' }, context());
    expect(found.isError).toBeFalsy();
    expect(found.content).toContain('fake (function) a.fake:1:10');
    expect((await lsp({ operation: 'workspace_symbols', path: 'a.fake' }, context())).content).toContain('requires "query"');
  });

  it('says so when the server does not offer callers or symbols', async () => {
    setLspServersForTests([{ id: 'fake', label: 'Fake', extensions: ['.fake'], languageIds: { '.fake': 'plaintext' }, command: process.execPath, args: [FAKE], env: { FAKE_MODE: 'bare' } }]);
    await stopAllLspServers();
    expect((await lsp({ operation: 'callers', path: 'a.fake', symbol: 'fake' }, context())).content).toContain('does not offer callers');
  });
});

describe('the text edits a server sends', () => {
  it('applies them to the text they were made for, from the end so positions stay right', () => {
    expect(applyTextEdits('ab\ncd\n', [{ startLine: 0, startCharacter: 0, endLine: 0, endCharacter: 1, newText: 'XY' }, { startLine: 1, startCharacter: 1, endLine: 1, endCharacter: 2, newText: 'Z' }])).toBe('XYb\ncZ\n');
  });

  it('reads a workspace edit in either shape, and drops other URIs', () => {
    const one = workspaceEditFiles({ changes: { 'file:///p/a.ts': [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } }, newText: 'x' }], 'untitled:1': [] } });
    expect(one).toEqual([{ file: '/p/a.ts', edits: [{ startLine: 0, startCharacter: 0, endLine: 0, endCharacter: 3, newText: 'x' }] }]);
    const two = workspaceEditFiles({ documentChanges: [{ textDocument: { uri: 'file:///p/b.ts' }, edits: [{ range: { start: { line: 2, character: 1 }, end: { line: 2, character: 2 } }, newText: 'y' }] }] });
    expect(two).toEqual([{ file: '/p/b.ts', edits: [{ startLine: 2, startCharacter: 1, endLine: 2, endCharacter: 2, newText: 'y' }] }]);
    expect(workspaceEditFiles(null)).toEqual([]);
  });
});
