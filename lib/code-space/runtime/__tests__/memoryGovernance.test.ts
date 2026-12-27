import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { formatMemoryContext, MEMORY_BUDGET_CHARS, MemoryManager, PROJECT_MEMORY_DIR, STALE_AFTER_MS } from '../memoryManager';
import { decideProposalItem } from '../learning/learningDecisions';
import { readLearningStore } from '../learning/learningStore';
import { listMemories, proposeMemoryUpdate } from '../tools/memoryTools';

let root: string;
const saved = process.env.CODOPTIC_STATE_DIR;
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 28);

beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-memory-gov-'));
  process.env.CODOPTIC_STATE_DIR = path.join(root, 'state');
  await mkdir(path.join(root, PROJECT_MEMORY_DIR), { recursive: true });
});

afterEach(async () => {
  process.env.CODOPTIC_STATE_DIR = saved;
  await rm(root, { recursive: true, force: true });
});

async function writeMemory(name: string, content: string, modifiedAt: number): Promise<string> {
  const file = path.join(root, PROJECT_MEMORY_DIR, name);
  await writeFile(file, content, 'utf8');
  await utimes(file, modifiedAt / 1000, modifiedAt / 1000);
  return file;
}

describe('project memory budget and age', () => {
  it('shows how much of the memory budget is used, in the context a run receives', async () => {
    await writeMemory('decisions.md', '# Decisions\nKeep small diffs.\n', NOW);
    const context = await new MemoryManager(undefined, () => NOW).collectRelevant(root, 'anything', 2);
    expect(context.budget.budgetChars).toBe(MEMORY_BUDGET_CHARS);
    expect(context.budget.usedChars).toBeGreaterThan(0);
    expect(formatMemoryContext(context)).toContain(`Memory budget: ${context.budget.usedChars} of ${MEMORY_BUDGET_CHARS} characters used`);
  });

  it('marks a memory not used for 30 days as old, and never deletes it', async () => {
    const file = await writeMemory('decisions.md', '# Decisions\nOld rule.\n', NOW - 40 * DAY);
    const manager = new MemoryManager(undefined, () => NOW);
    const [item] = (await manager.inventory(root)).files;
    expect(item).toMatchObject({ path: 'memories/decisions.md', stale: true });
    expect(formatMemoryContext(await manager.collectRelevant(root, 'anything', 2))).toContain('OLD');
    // Old is a marking, not a deletion: the file is still on disk.
    expect((await stat(file)).isFile()).toBe(true);
  });

  it('lists old memories as old and shows the budget, in list_memories', async () => {
    await writeMemory('decisions.md', '# Decisions\nOld rule.\n', NOW - 40 * DAY);
    const result = await listMemories({} as never, { root, runId: 'run-1' } as never);
    expect(result.content).toContain('memories/decisions.md (OLD: not used for 30 days or more)');
    expect(result.content).toContain('Memory budget:');
  });

  it('counts a read as use, so the 30 days start again from the last read', async () => {
    await writeMemory('decisions.md', '# Decisions\nOld rule.\n', NOW - 40 * DAY);
    await new MemoryManager(undefined, () => NOW).read(root, 'memories/decisions.md');
    const later = (days: number) => new MemoryManager(undefined, () => NOW + days * DAY).inventory(root);
    expect((await later(29)).files[0]?.stale).toBe(false);
    expect((await later(31)).files[0]?.stale).toBe(true);
    expect(STALE_AFTER_MS).toBe(30 * DAY);
  });
});

describe('what a run wants to remember', () => {
  const host = { decide: () => ({ permission: 'allowed', reason: '' }), parkApproval: async () => null };
  const ctx = (): Record<string, unknown> => ({ root, runId: 'run-1', autonomy: 'full', permissionMode: 'edit', emitRuntime: async () => undefined });
  const call = (content: string) => ({ id: 'c1', name: 'propose_memory_update', input: { path: 'decisions.md', content, reason: 'the person asked' } });

  it('holds a memory write until the person approves it, and writes nothing before', async () => {
    const result = await proposeMemoryUpdate(host as never, call('# Decisions\nKeep small diffs.\n') as never, ctx() as never);
    expect(result.content).toContain('NOT saved');
    await expect(readFile(path.join(root, PROJECT_MEMORY_DIR, 'decisions.md'), 'utf8')).rejects.toThrow();
    const store = await readLearningStore(root);
    const item = store.proposals[0]?.items[0];
    expect(item).toMatchObject({ kind: 'memory', path: 'memories/decisions.md' });
    const decided = await decideProposalItem(root, store.proposals[0]!.id, item!.id, { action: 'approve' });
    expect(decided).toEqual({ ok: true });
    expect(await readFile(path.join(root, PROJECT_MEMORY_DIR, 'decisions.md'), 'utf8')).toContain('Keep small diffs.');
  });

  it('a rejected memory is not proposed again', async () => {
    await proposeMemoryUpdate(host as never, call('# Decisions\nUse tabs.\n') as never, ctx() as never);
    const store = await readLearningStore(root);
    await decideProposalItem(root, store.proposals[0]!.id, store.proposals[0]!.items[0]!.id, { action: 'reject' });
    await proposeMemoryUpdate(host as never, call('# Decisions\nUse tabs.\n') as never, ctx() as never);
    expect((await readLearningStore(root)).proposals).toEqual([]);
  });
});
