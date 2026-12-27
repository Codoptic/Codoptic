import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetTypeDiagnostics } from '@/lib/code-space/agent/typeDiagnostics';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { knowledgeGraphPaths } from '../knowledgeGraph';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';

// read_lints checks the files that import an edited file, and reports only the errors the edit made there (harness gap 3).

const UTIL_BEFORE = 'export function double(n: number): number {\n  return n * 2;\n}\n';
const UTIL_SIGNATURE = 'export function double(n: string): string {\n  return n + n;\n}\n';
const CALLER = "import { double } from './util';\nexport const four = double(2);\n";

let root: string;
let state: string;
const saved = process.env.CODOPTIC_STATE_DIR;

beforeEach(() => {
  resetTypeDiagnostics();
  root = mkdtempSync(path.join(process.cwd(), '.tmp-readlints-'));
  state = mkdtempSync(path.join(os.tmpdir(), 'readlints-state-'));
  process.env.CODOPTIC_STATE_DIR = state;
  writeFileSync(path.join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', noEmit: true, types: [] }, include: ['src'] }));
  mkdirSync(path.join(root, 'src'));
  writeFileSync(path.join(root, 'src/util.ts'), UTIL_SIGNATURE);
  writeFileSync(path.join(root, 'src/a.ts'), CALLER);
});

afterEach(() => {
  if (saved === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = saved;
  rmSync(root, { recursive: true, force: true });
  rmSync(state, { recursive: true, force: true });
});

function writeGraph(edges: Array<{ from: string; to: string; type: string }>) {
  const graph = knowledgeGraphPaths(root);
  mkdirSync(graph.dir, { recursive: true });
  writeFileSync(graph.jsonPath, JSON.stringify({ generatedAt: 1, root, nodes: [], edges, godNodes: [], metrics: {} }));
}

function context(): CodeAgentContext {
  return {
    root,
    runId: `run-lints-${Math.random()}`,
    projectId: 'proj',
    sessionId: 'sess',
    autonomy: 'full_access_local',
    emit: (_event: AgentSSEEvent) => undefined,
    emitRuntime: async () => {},
    ledger: new Map([['src/util.ts', { afterContent: UTIL_SIGNATURE, beforeContent: UTIL_BEFORE, existedBefore: true }]]),
    proposedFiles: new Set(),
    proposedLedger: new Map(),
    editFailures: new Map(),
    readFiles: new Set(),
    artifacts: new Map(),
    checkpoints: [],
    registry: createDefaultToolRegistry(),
    permission: new PermissionManager(),
    terminal: new TerminalRunner(),
  } as unknown as CodeAgentContext;
}

describe('read_lints and the files that import an edited file', () => {
  it('reports the caller that the edit broke, and only that', async () => {
    writeGraph([{ from: 'src/a.ts', to: 'src/util.ts', type: 'imports' }]);
    const result = await new ToolExecutor().execute({ id: 'l1', name: 'read_lints', input: {} }, context());
    expect(result.isError).toBeFalsy();
    expect(result.content).toContain('New type errors in src/a.ts, which imports src/util.ts');
    expect(result.content).toContain('src/a.ts:2 TS2345');
  });

  it('says so when the import graph is not built, rather than reporting no problems', async () => {
    const result = await new ToolExecutor().execute({ id: 'l2', name: 'read_lints', input: {} }, context());
    expect(result.content).toContain('The import graph is not built, so files that import src/util.ts were not checked');
  });
});
