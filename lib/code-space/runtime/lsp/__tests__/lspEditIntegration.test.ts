import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PermissionManager } from '../../permissionManager';
import { TerminalRunner } from '../../terminalRunner';
import { ToolExecutor, type CodeAgentContext } from '../../toolExecutor';
import { createDefaultToolRegistry } from '../../toolRegistry';
import { stopAllLspServers } from '../manager';
import { setLspServersForTests } from '../servers';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';

// The language server note reaches the model through the real edit tools.

const FAKE = path.join(process.cwd(), 'lib/code-space/runtime/lsp/__fixtures__/fakeServer.mjs');
let root: string;
const saved = process.env.CODE_SPACE_LSP;

function context(): CodeAgentContext {
  return {
    root,
    runId: 'run-lsp',
    projectId: 'proj',
    sessionId: 'sess',
    autonomy: 'full_access_local',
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

beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-lsp-edit-'));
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

describe('language server errors in the edit result', () => {
  it('create_files and edit_file both report errors the edit introduced, and leave the file written', async () => {
    const executor = new ToolExecutor();
    const ctx = context();
    const created = await executor.execute({ id: 'c1', name: 'create_files', input: { files: [{ path: 'a.fake', content: 'fine\nBAD here\n', reason: 'test' }] } }, ctx);
    expect(created.isError).toBeFalsy();
    expect(created.content).toContain('New Fake errors this edit introduced in a.fake');
    expect(created.content).toContain('a.fake:2:1');
    expect(await readFile(path.join(root, 'a.fake'), 'utf8')).toContain('BAD here');

    await executor.execute({ id: 'r1', name: 'read_file', input: { path: 'a.fake' } }, ctx);
    const unchanged = await executor.execute({ id: 'e1', name: 'edit_file', input: { edits: [{ path: 'a.fake', search: 'fine', replace: 'still fine', reason: 'test' }] } }, ctx);
    expect(unchanged.isError).toBeFalsy();
    expect(unchanged.content).not.toContain('New Fake errors');

    const worse = await executor.execute({ id: 'e2', name: 'edit_file', input: { edits: [{ path: 'a.fake', search: 'still fine', replace: 'BAD too', reason: 'test' }] } }, ctx);
    expect(worse.content).toContain('New Fake errors this edit introduced in a.fake');
  });

  it('a file type with no server edits exactly as before', async () => {
    const result = await new ToolExecutor().execute({ id: 'c2', name: 'create_files', input: { files: [{ path: 'notes.txt', content: 'BAD\n', reason: 'test' }] } }, context());
    expect(result.isError).toBeFalsy();
    expect(result.content).not.toContain('errors this edit introduced');
  });
});
