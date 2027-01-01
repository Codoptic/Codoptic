import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ToolCall } from '@/lib/agent/providers';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';

// With ripgrep missing, search falls back to the in-process walk. Its note says it searches every file type, so it must.
let root: string;
let savedPath: string | undefined;

beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-search-types-'));
  await mkdir(path.join(root, 'src'), { recursive: true });
  await writeFile(path.join(root, 'src', 'app.ts'), 'const needle = 1;\n', 'utf8');
  await writeFile(path.join(root, 'logo.svg'), '<svg><text>needle</text></svg>\n', 'utf8');
  await writeFile(path.join(root, 'analysis.ipynb'), '{"cells": ["needle"]}\n', 'utf8');
  await writeFile(path.join(root, 'page.erb'), '<%= needle %>\n', 'utf8');
  await writeFile(path.join(root, 'App.csproj'), '<Project>needle</Project>\n', 'utf8');
  savedPath = process.env.PATH;
  // No ripgrep on the path: the search cannot start it, and uses the fallback.
  process.env.PATH = '';
});

afterEach(async () => {
  process.env.PATH = savedPath;
  await rm(root, { recursive: true, force: true });
});

function contextFor(): CodeAgentContext {
  return {
    root, runId: 'run-search', projectId: 'p', sessionId: 's-search', autonomy: 'full_access_local',
    emit: () => {}, emitRuntime: async () => {}, ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(),
    editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
    registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
  } as unknown as CodeAgentContext;
}

describe('search without ripgrep', () => {
  it('finds matches in .svg, .ipynb, .erb and .csproj files, as its note says it does', async () => {
    const call: ToolCall = { id: 's', name: 'search_text', input: { query: 'needle' } };
    const result = await new ToolExecutor().execute(call, contextFor());
    expect(result.content).toMatch(/logo\.svg/);
    expect(result.content).toMatch(/analysis\.ipynb/);
    expect(result.content).toMatch(/page\.erb/);
    expect(result.content).toMatch(/App\.csproj/);
    expect(result.content).toMatch(/src\/app\.ts/);
  });
});
