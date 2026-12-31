import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { formatMemoryContext, MemoryManager } from '../memoryManager';

// What a run is told about project memories: a path a memory names that is gone is said so, two memories that give one
// setting two values are both marked with their dates, and the budget counts only what was sent and says what was left out.

let root: string;
let stateBefore: string | undefined;

beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-memory-notes-'));
  await mkdir(path.join(root, 'memories'), { recursive: true });
  await mkdir(path.join(root, 'lib', 'present'), { recursive: true });
  await writeFile(path.join(root, 'lib', 'present', 'real.ts'), 'export const real = 1;\n');
  stateBefore = process.env.CODOPTIC_STATE_DIR;
  process.env.CODOPTIC_STATE_DIR = path.join(os.tmpdir(), `memory-notes-state-${path.basename(root)}`);
});

afterEach(async () => {
  if (stateBefore === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = stateBefore;
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
  await rm(process.env.CODOPTIC_STATE_DIR!, { recursive: true, force: true, maxRetries: 5 });
});

async function memory(name: string, text: string, changed?: string): Promise<void> {
  const file = path.join(root, 'memories', name);
  await writeFile(file, text, 'utf8');
  if (changed) {
    const when = new Date(changed);
    await utimes(file, when, when);
  }
}

const request = 'Review the retry and deploy setup for the project.';

describe('a memory that names a file', () => {
  it('says so when the file is not in the project', async () => {
    await memory('project-notes.md', '# Notes\nRetry logic is in `lib/net/retry.ts`, function `retryWithBackoff`. Run `npm run test:unit`.\n');
    const context = await new MemoryManager().collectRelevant(root, 'Review the retry logic in lib/net.');
    const text = formatMemoryContext(context);
    expect(text).toContain('lib/net/retry.ts');
    expect(text).toMatch(/lib\/net\/retry\.ts[^\n]*not in the project/);
  });

  it('is not marked when the same path exists under another package of the project', async () => {
    await mkdir(path.join(root, 'packages', 'web', 'src', 'api'), { recursive: true });
    await writeFile(path.join(root, 'packages', 'web', 'src', 'api', 'client.ts'), 'export const client = 1;\n');
    await memory('project-notes.md', '# Notes\nThe API client is `src/api/client.ts`.\n');
    const text = formatMemoryContext(await new MemoryManager().collectRelevant(root, 'Review the API client.'));
    expect(text).not.toContain('not in the project');
  });

  it('is not marked when the file is there', async () => {
    await memory('project-notes.md', '# Notes\nThe client is in `lib/present/real.ts`.\n');
    const text = formatMemoryContext(await new MemoryManager().collectRelevant(root, 'Review the client code.'));
    expect(text).not.toContain('not in the project');
  });

  it('is not marked for a file it says to create, an example, a URL or a pattern', async () => {
    await memory(
      'project-notes.md',
      [
        '# Notes',
        'Create `lib/new/thing.ts` for the parser.',
        'For example `lib/sample/demo.ts` shows the shape.',
        'Docs are at https://example.com/docs/guide.md for reference.',
        'All tests match `src/**/*.test.ts`.',
      ].join('\n') + '\n',
    );
    const text = formatMemoryContext(await new MemoryManager().collectRelevant(root, 'Review the parser code.'));
    expect(text).not.toContain('not in the project');
  });
});

describe('two memories that disagree on one setting', () => {
  it('marks both, with the date each file last changed', async () => {
    await memory('decisions.md', '# Decisions\ndeploy_target: vercel\n', '2026-11-15T00:00:00Z');
    await memory('project-context.md', '# Context\ndeploy_target: fly\n', '2026-12-01T00:00:00Z');
    const text = formatMemoryContext(await new MemoryManager().collectRelevant(root, request));
    expect(text).toMatch(/deploy_target[^\n]*vercel[^\n]*2026-11-15/);
    expect(text).toMatch(/deploy_target[^\n]*fly[^\n]*2026-12-01/);
    expect(text).toContain('may be out of date');
  });

  it('is not marked for the same value, dates, or different words', async () => {
    await memory('decisions.md', '# Decisions\ndeploy_target: vercel\nLast checked: 2026-01-02\nRelease notes are in the ticket.\n', '2026-11-15T00:00:00Z');
    await memory('project-context.md', '# Context\ndeploy_target: vercel\nLast checked: 2026-03-04\nThe team likes small steps.\n', '2026-12-01T00:00:00Z');
    const text = formatMemoryContext(await new MemoryManager().collectRelevant(root, request));
    expect(text).not.toContain('may be out of date');
  });
});

describe('the memory budget and what was left out', () => {
  it('counts only the memories sent, and names those left out', async () => {
    const body = (n: number) => `# Memory ${n}\nDeploy notes for project part ${n}. ${'x'.repeat(4_980)}\n`;
    for (let n = 1; n <= 6; n += 1) await memory(`deploy-${n}.md`, body(n));
    const context = await new MemoryManager().collectRelevant(root, 'Review the deploy notes.', 4);
    const sent = context.entries.reduce((sum, entry) => sum + entry.content.length, 0);
    expect(context.budget.usedChars).toBe(sent);
    const text = formatMemoryContext(context);
    expect(text).toMatch(/Left out of this run[^\n]*deploy-[56]\.md/);
    // The note must point at a tool that can really fetch one of them.
    expect(text).toContain('read_memory');
    const { ToolExecutor } = await import('../toolExecutor');
    const read = await new ToolExecutor().execute({ id: 'm1', name: 'read_memory', input: { path: 'memories/deploy-6.md' } }, { root, runId: 'run-notes', autonomy: 'auto_safe_tools', emit: () => undefined, emitRuntime: async () => undefined } as never);
    expect(read.isError).toBeFalsy();
    expect(read.content).toContain('Deploy notes for project part 6');
  });
});

describe('ordinary memories are sent untouched', () => {
  it('adds no note for plain notes, decisions and preferences', async () => {
    await memory('user-preferences.md', '# Preferences\nUse Australian English.\nKeep answers short.\n');
    await memory('decisions.md', '# Decisions\nWe chose Postgres for storage.\nStatus: open for review.\n');
    const text = formatMemoryContext(await new MemoryManager().collectRelevant(root, 'Review the storage decision.'));
    expect(text).toContain('MEMORY memories/decisions.md');
    expect(text).not.toContain('Note:');
    expect(text).not.toContain('not in the project');
    expect(text).not.toContain('may be out of date');
    expect(text).not.toContain('Left out of this run');
  });
});
