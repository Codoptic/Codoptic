import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildCodeSeedMessage } from '../codeAgentLoop';
import { invalidateRepositoryFileCache } from '../repoMap';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { alreadyRead } from './alreadyRead';

// repo_map is focused on the files this run has read or changed, without being asked. A repository too big to list
// gets a ranked map in its first message.

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-repomap-focus-'));
  await mkdir(path.join(root, 'src'), { recursive: true });
  await writeFile(path.join(root, 'src', 'billing.ts'), 'export function invoiceTotal(items: number[]) {\n  return items.length;\n}\n');
  await writeFile(path.join(root, 'src', 'users.ts'), 'export function findUser(id: string) {\n  return id;\n}\n');
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function makeContext(readFiles: Set<string>): CodeAgentContext {
  const events: AgentSSEEvent[] = [];
  return {
    root,
    runId: 'run-map',
    projectId: 'proj-map',
    sessionId: 'sess-map',
    autonomy: 'auto_safe_tools',
    emit: (event) => {
      events.push(event);
    },
    emitRuntime: async () => {},
    ledger: new Map(),
    proposedFiles: new Set(),
    proposedLedger: new Map(),
    editFailures: new Map(),
    readFiles: readFiles.size ? readFiles : alreadyRead(),
    artifacts: new Map(),
    checkpoints: [],
    registry: createDefaultToolRegistry(),
    permission: new PermissionManager(),
    terminal: new TerminalRunner(),
  };
}

describe('repo_map focus', () => {
  it('is focused on the files read so far, with nothing asked for', async () => {
    const result = await new ToolExecutor().execute({ id: 'm1', name: 'repo_map', input: {} }, makeContext(new Set(['src/billing.ts'])));
    expect(result.content).toMatch(/focused on src\/billing\.ts/);
  });

  it('is not focused when the run has read nothing', async () => {
    const result = await new ToolExecutor().execute({ id: 'm2', name: 'repo_map', input: {} }, makeContext(new Set()));
    expect(result.content).not.toMatch(/focused on/);
  });
});

describe('the first message of a repository too big to list', () => {
  it('carries a ranked map, and a small repository does not', async () => {
    const small = await buildCodeSeedMessage(root, 'fix invoices', { files: [], skeletons: [] } as never, [], undefined, 'test-model');
    expect(small).not.toMatch(/Repository map, ranked/);

    // Enough files to pass the listing cut-off for any window.
    const many = path.join(root, 'many');
    await mkdir(many, { recursive: true });
    await Promise.all(Array.from({ length: 1_200 }, (_, index) => writeFile(path.join(many, `f${index}.ts`), `export const v${index} = ${index};\n`)));
    invalidateRepositoryFileCache(root);
    // A greeting got the same brief as a feature, "no run claims success with zero changed files" included, and files were changed for it.
    expect(small).toMatch(/When the task asks for no change to the files .* answer it and change nothing/);
    expect(small.indexOf('asks for no change')).toBeLessThan(small.indexOf('Definition of Done'));
    const big = await buildCodeSeedMessage(root, 'fix invoices', { files: [], skeletons: [] } as never, [], undefined, 'test-model');
    expect(big).toMatch(/Repository map, ranked by how much other code uses each symbol/);
    // The map lists symbols under its header and stays within its small token budget (about four characters a token).
    const start = big.indexOf('Repository map, ranked');
    const map = big.slice(start, big.indexOf('\n\n', start));
    expect(map).toMatch(/export const v\d+/);
    expect(map.length).toBeLessThan(1_500 * 4 + 600);
  }, 60_000);
});
