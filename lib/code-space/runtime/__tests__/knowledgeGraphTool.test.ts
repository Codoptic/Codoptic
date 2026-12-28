import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { projectStateDir } from '@/lib/code-space/projectStateDir';
import type { ToolCall } from '@/lib/agent/providers';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { knowledgeGraphPaths, type KnowledgeGraph } from '../knowledgeGraph';
import { isReadOnlyTool } from '../toolBudget';

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-kg-tool-'));
});
afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
  await rm(projectStateDir(tmpDir), { recursive: true, force: true });
});

function makeContext(): CodeAgentContext {
  return {
    root: tmpDir, runId: 'run-kg', projectId: 'proj-kg', sessionId: 'sess-kg', autonomy: 'full_access_local',
    emit: () => {}, emitRuntime: async () => {},
    ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(),
    readFiles: new Set(), artifacts: new Map(), checkpoints: [],
    registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
  };
}

const call = (input: Record<string, unknown> = {}): ToolCall => ({ id: 'kg1', name: 'knowledge_graph', input });

async function writeGraph(graph: KnowledgeGraph): Promise<void> {
  const dir = knowledgeGraphPaths(tmpDir).dir;
  await mkdir(dir, { recursive: true });
  await writeFile(knowledgeGraphPaths(tmpDir).jsonPath, JSON.stringify(graph), 'utf8');
}

describe('knowledge_graph (dispatched through ToolExecutor)', () => {
  it('is a read-only tool', () => {
    expect(isReadOnlyTool('knowledge_graph')).toBe(true);
  });

  it('says the graph is not built yet when none is cached', async () => {
    const result = await new ToolExecutor().execute(call(), makeContext());
    expect(result.isError).toBeFalsy();
    expect(result.content).toMatch(/not built/i);
  });

  it('names the hubs and a file\'s neighbours from the cached graph', async () => {
    await writeGraph({
      generatedAt: Date.now(),
      root: tmpDir,
      nodes: [
        { id: 'lib/a.ts', path: 'lib/a.ts', language: 'typescript', loc: 10, degree: 4, incoming: 2, outgoing: 2, community: 0, isGod: true },
        { id: 'lib/b.ts', path: 'lib/b.ts', language: 'typescript', loc: 8, degree: 1, incoming: 1, outgoing: 0, community: 0, isGod: false },
      ],
      edges: [{ from: 'lib/a.ts', to: 'lib/b.ts', type: 'imports' }],
      godNodes: ['lib/a.ts'],
      metrics: { fileCount: 2, edgeCount: 1, communityCount: 1, godNodeCount: 1 },
    });
    const hubs = await new ToolExecutor().execute(call(), makeContext());
    expect(hubs.isError).toBeFalsy();
    expect(hubs.content).toMatch(/lib\/a\.ts/);
    const one = await new ToolExecutor().execute(call({ path: 'lib/a.ts' }), makeContext());
    expect(one.isError).toBeFalsy();
    expect(one.content).toMatch(/lib\/b\.ts/);
  });

  it('still reads the project graph after the run has entered a worktree', async () => {
    await writeGraph({
      generatedAt: Date.now(),
      root: tmpDir,
      nodes: [{ id: 'lib/a.ts', path: 'lib/a.ts', language: 'typescript', loc: 10, degree: 4, incoming: 2, outgoing: 2, community: 0, isGod: true }],
      edges: [],
      godNodes: ['lib/a.ts'],
      metrics: { fileCount: 1, edgeCount: 0, communityCount: 1, godNodeCount: 1 },
    });
    const copy = path.join(tmpDir, 'copy');
    await mkdir(copy);
    const ctx = { ...makeContext(), root: copy, worktreeHome: tmpDir };
    const hubs = await new ToolExecutor().execute(call(), ctx);
    expect(hubs.isError).toBeFalsy();
    expect(hubs.content).toMatch(/lib\/a\.ts/);
    expect(hubs.content).not.toMatch(/not built/i);
    expect(hubs.content).toMatch(/Stale/);
  });

  it('refuses a secret path and a path outside the project', async () => {
    await writeGraph({
      generatedAt: Date.now(), root: tmpDir, nodes: [], edges: [], godNodes: [],
      metrics: { fileCount: 0, edgeCount: 0, communityCount: 0, godNodeCount: 0 },
    });
    const secret = await new ToolExecutor().execute(call({ path: '.env' }), makeContext());
    expect(secret.isError).toBe(true);
    const outside = await new ToolExecutor().execute(call({ path: '../secret.ts' }), makeContext());
    expect(outside.isError).toBe(true);
  });
});
