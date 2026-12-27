import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { newTypeErrorsInImporters, resetTypeDiagnostics } from '@/lib/code-space/agent/typeDiagnostics';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { knowledgeGraphPaths } from '../knowledgeGraph';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';

// An edit that changes what a file exports is checked in the files that import it, within the same edit's result (H3).

const UTIL_BEFORE = 'export function double(n: number): number {\n  return n * 2;\n}\n';
const UTIL_SIGNATURE = 'export function double(n: string): string {\n  return n + n;\n}\n';
const UTIL_BODY = 'export function double(n: number): number {\n  return n + n;\n}\n';
const CALLER = "import { double } from './util';\nexport const four = double(2);\n";

let root: string;
let state: string;
const saved = process.env.CODOPTIC_STATE_DIR;

beforeEach(() => {
  resetTypeDiagnostics();
  // Inside the working folder: the edit tools refuse paths under /var, where the system temp folder lives.
  root = mkdtempSync(path.join(process.cwd(), '.tmp-importer-check-'));
  state = mkdtempSync(path.join(os.tmpdir(), 'importer-state-'));
  process.env.CODOPTIC_STATE_DIR = state;
  writeFileSync(path.join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', noEmit: true, types: [] }, include: ['src'] }));
  mkdirSync(path.join(root, 'src'));
  writeFileSync(path.join(root, 'src/util.ts'), UTIL_BEFORE);
  writeFileSync(path.join(root, 'src/a.ts'), CALLER);
  // The import graph the run already has: a.ts imports util.ts.
  const graph = knowledgeGraphPaths(root);
  mkdirSync(graph.dir, { recursive: true });
  writeFileSync(graph.jsonPath, JSON.stringify({ generatedAt: 1, root, nodes: [], edges: [{ from: 'src/a.ts', to: 'src/util.ts', type: 'imports' }], godNodes: [], metrics: {} }));
});

afterEach(() => {
  if (saved === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = saved;
  rmSync(root, { recursive: true, force: true });
  rmSync(state, { recursive: true, force: true });
});

function context(): CodeAgentContext {
  return {
    root,
    runId: 'run-importer',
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
  } as CodeAgentContext;
}

describe('newTypeErrorsInImporters', () => {
  it('reports the caller that a changed signature breaks, and nothing when the caller still fits', () => {
    writeFileSync(path.join(root, 'src/util.ts'), UTIL_SIGNATURE);
    const broken = newTypeErrorsInImporters(root, 'src/util.ts', UTIL_BEFORE, UTIL_SIGNATURE, ['src/a.ts']);
    expect(broken.unchecked).toBe(0);
    expect(broken.found).toHaveLength(1);
    expect(broken.found[0]).toMatchObject({ file: 'src/a.ts' });
    expect(broken.found[0]!.issues[0]).toMatchObject({ code: 2345, line: 2 });

    writeFileSync(path.join(root, 'src/util.ts'), UTIL_BODY);
    expect(newTypeErrorsInImporters(root, 'src/util.ts', UTIL_BEFORE, UTIL_BODY, ['src/a.ts']).found).toEqual([]);
  });

  it('a caller that already had an error is not reported again', () => {
    // Before the edit the caller already fails (a number is not a string). After it, the argument is wrong instead: only that is new.
    writeFileSync(path.join(root, 'src/a.ts'), "import { double } from './util';\nexport const four: string = double(2);\n");
    writeFileSync(path.join(root, 'src/util.ts'), UTIL_SIGNATURE);
    const result = newTypeErrorsInImporters(root, 'src/util.ts', UTIL_BEFORE, UTIL_SIGNATURE, ['src/a.ts']);
    expect(result.found[0]!.issues.map((issue) => issue.code)).toEqual([2345]);
  });
});

describe('an edit to a file other files import', () => {
  it('reports the broken caller in the same edit result', async () => {
    const executor = new ToolExecutor();
    const ctx = context();
    await executor.execute({ id: 'r1', name: 'read_file', input: { path: 'src/util.ts' } }, ctx);
    const result = await executor.execute({ id: 'e1', name: 'edit_file', input: { edits: [{ path: 'src/util.ts', search: 'export function double(n: number): number {', replace: 'export function double(n: string): string {', reason: 'Take text.' }] } }, ctx);
    expect(result.isError).toBeFalsy();
    expect(result.content).toContain('New type errors in src/a.ts, which imports src/util.ts');
    expect(result.content).toContain('src/a.ts:2 TS2345');
  });

  it('says nothing about callers when the edit only changes a body', async () => {
    const ctx = context();
    const executor = new ToolExecutor();
    await executor.execute({ id: 'r2', name: 'read_file', input: { path: 'src/util.ts' } }, ctx);
    const result = await executor.execute({ id: 'e2', name: 'edit_file', input: { edits: [{ path: 'src/util.ts', search: 'return n * 2;', replace: 'return n + n;', reason: 'Same result.' }] } }, ctx);
    expect(result.isError).toBeFalsy();
    expect(result.content).not.toContain('which imports src/util.ts');
  });
});
