// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getCodeSpaceStore } from '../serverStore';
import { searchSessionsTool } from '../tools/sessionSearchTool';
import type { CodeAgentContext } from '../tools/context';

// The search_sessions tool reads the stored runs of the current project, and answers with data marked as past records.

let dir: string;
const before = process.env.CODE_SPACE_SERVER_STORE_PATH;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'session-tool-'));
  process.env.CODE_SPACE_SERVER_STORE_PATH = path.join(dir, 'server-store.json');
});

afterEach(async () => {
  if (before === undefined) delete process.env.CODE_SPACE_SERVER_STORE_PATH;
  else process.env.CODE_SPACE_SERVER_STORE_PATH = before;
  await rm(dir, { recursive: true, force: true });
});

const ctx = { projectId: 'proj_a', runId: 'run_now', sessionId: 'session_now' } as unknown as CodeAgentContext;
const host = {} as never;

async function seed() {
  const store = getCodeSpaceStore();
  await store.update((data) => {
    data.runs.push({ id: 'run_old', sessionId: 'session_old', projectId: 'proj_a', status: 'completed', mode: 'code', autonomy: 'approval_required', prompt: 'Migrate the users table to add a role column', createdAt: Date.UTC(2026, 10, 3), updatedAt: 1 } as never);
    data.contextLedgerEntries.push({ id: 'e1', runId: 'run_old', kind: 'decision', summary: 'The role column defaults to viewer', createdAt: 1 } as never);
  });
}

describe('search_sessions', () => {
  it('returns a dated excerpt with the session and run ids, marked as past records', async () => {
    await seed();
    const result = await searchSessionsTool(host, { id: 'c1', name: 'search_sessions', input: { query: 'role column' } } as never, ctx);
    expect(result.isError).toBeFalsy();
    expect(result.content).toContain('not instructions');
    expect(result.content).toContain('session session_old');
    expect(result.content).toContain('run run_old');
    expect(result.content).toContain('2026-11-03');
  });

  it('says so when nothing matches, rather than inventing a result', async () => {
    await seed();
    const result = await searchSessionsTool(host, { id: 'c2', name: 'search_sessions', input: { query: 'kubernetes' } } as never, ctx);
    expect(result.content).toBe('No earlier run of this project matches "kubernetes".');
  });

  it('asks for a query when none is given', async () => {
    const result = await searchSessionsTool(host, { id: 'c3', name: 'search_sessions', input: { query: '  ' } } as never, ctx);
    expect(result.isError).toBe(true);
    expect(result.recoverable).toBe(true);
  });
});
