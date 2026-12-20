// @vitest-environment node
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { invalidateRepositoryFileCache, listRepositoryFiles } from '../../repoMap';
import { renderRepoMap } from '../render';
import { rankFiles } from '../rank';
import { dropIndexMemory, refreshIndex } from '../store';
import { extractTags } from '../tags';

// Parity build, symbol index: the outline ranks code by how much of the project depends on it, stays inside its
// budget, follows the task's focus, and only reads again what changed.

let root: string;
let state: string;
const saved = process.env.CODOPTIC_STATE_DIR;

const write = async (rel: string, content: string) => {
  await mkdir(path.dirname(path.join(root, rel)), { recursive: true });
  await writeFile(path.join(root, rel), content);
};

async function fixture() {
  await write('src/core.ts', 'export class Engine { start() {} }\nexport function createEngine(): Engine { return new Engine(); }\nexport interface EngineOptions { fast: boolean }\n');
  await write('src/a.ts', "import { createEngine } from './core';\nexport function runA() { return createEngine(); }\n");
  await write('src/b.ts', "import { createEngine, Engine } from './core';\nexport function runB(e: Engine) { return createEngine(); }\n");
  await write('src/c.ts', "import { Engine } from './core';\nexport class Cache { constructor(private e: Engine) {} }\n");
  await write('src/leaf.ts', "import { createEngine } from './core';\nexport function lonelyHelperForLeaf() { return createEngine(); }\n");
  await write('docs/readme.md', '# not source');
}

async function snapshot() {
  invalidateRepositoryFileCache(root);
  return refreshIndex(root, await listRepositoryFiles(root));
}

beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-symbols-'));
  state = await mkdtemp(path.join(os.tmpdir(), 'symbols-state-'));
  process.env.CODOPTIC_STATE_DIR = state;
  dropIndexMemory();
  await fixture();
});

afterEach(async () => {
  if (saved === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = saved;
  dropIndexMemory();
  await rm(root, { recursive: true, force: true });
  await rm(state, { recursive: true, force: true });
});

describe('ranking', () => {
  it('ranks the file everything depends on first, and a file nothing uses last', async () => {
    const { tags } = await snapshot();
    const { fileRank } = rankFiles({ tags });
    const order = [...fileRank.entries()].sort((a, b) => b[1] - a[1]).map(([file]) => file);
    expect(order[0]).toBe('src/core.ts');
    expect(order.at(-1)).not.toBe('src/core.ts');
    expect(fileRank.get('src/core.ts')!).toBeGreaterThan(fileRank.get('src/a.ts')! * 2);
  });

  it('centres the ranking on the files the task is about', async () => {
    const { tags } = await snapshot();
    const plain = rankFiles({ tags }).fileRank;
    const focused = rankFiles({ tags, focusFiles: ['src/c.ts'] }).fileRank;
    expect(focused.get('src/c.ts')!).toBeGreaterThan(plain.get('src/c.ts')!);
    expect(focused.get('src/core.ts')!).toBeGreaterThan(focused.get('src/leaf.ts')!);
  });

  it('ignores a name defined in too many files to say anything', async () => {
    const tags = new Map<string, Awaited<ReturnType<typeof extractTags>> & object>();
    for (let index = 0; index < 12; index += 1) tags.set(`f${index}.ts`, { defs: [{ name: 'handler', kind: 'function', line: 1, signature: 'function handler()' }], refs: { handler: 3 } });
    const { fileRank } = rankFiles({ tags });
    const values = [...fileRank.values()];
    expect(Math.max(...values) - Math.min(...values)).toBeLessThan(1e-9);
  });
});

describe('the outline', () => {
  it('lists the most used definitions of the most used files, with their lines', async () => {
    const { tags } = await snapshot();
    const map = renderRepoMap(tags, { budgetTokens: 1500 });
    const lines = map.text.split('\n');
    expect(lines[0]).toBe('src/core.ts');
    expect(map.text).toContain('   1  export class Engine { start() {} }');
    expect(map.text).toContain('createEngine');
    expect(map.text).not.toContain('readme');
  });

  it('stays inside its budget however many files there are', async () => {
    for (let index = 0; index < 60; index += 1) await write(`src/gen/m${index}.ts`, `import { createEngine } from '../core';\nexport function generatedFunction${index}() { return createEngine(); }\n`);
    const { tags } = await snapshot();
    for (const budgetTokens of [200, 400, 1500]) {
      const map = renderRepoMap(tags, { budgetTokens });
      expect(map.text.length, String(budgetTokens)).toBeLessThanOrEqual(budgetTokens * 4);
      expect(map.text.startsWith('src/core.ts')).toBe(true);
    }
    expect(renderRepoMap(tags, { budgetTokens: 8000 }).files).toBeGreaterThan(renderRepoMap(tags, { budgetTokens: 200 }).files);
  });

  it('brings the focus forward: a named identifier and a named file', async () => {
    const { tags } = await snapshot();
    const byName = renderRepoMap(tags, { budgetTokens: 200, focus: ['lonelyHelperForLeaf'] });
    expect(byName.text).toContain('lonelyHelperForLeaf');
    expect(byName.matchedFocus).toEqual(['lonelyHelperForLeaf']);
    const byFile = renderRepoMap(tags, { budgetTokens: 200, focus: ['src/c.ts'] });
    expect(byFile.text).toContain('src/c.ts');
    expect(renderRepoMap(tags, { budgetTokens: 200, focus: ['doesNotExist'] }).matchedFocus).toEqual([]);
  });

  it('limits itself to a folder', async () => {
    await write('other/x.ts', 'export function elsewhere() {}\n');
    const { tags } = await snapshot();
    const map = renderRepoMap(tags, { budgetTokens: 1500, pathPrefix: 'other' });
    expect(map.text.split('\n')[0]).toBe('other/x.ts');
    expect(map.text).not.toContain('src/core.ts');
  });

  it('leaves test files out of the outline unless the task asks for them', async () => {
    await write('src/__tests__/core.test.ts', "import { createEngine } from '../core';\nexport function testHelperThatIsNotTheCode() { return createEngine(); }\n");
    const { tags } = await snapshot();
    expect(renderRepoMap(tags, { budgetTokens: 1500 }).text).not.toContain('testHelperThatIsNotTheCode');
    expect(renderRepoMap(tags, { budgetTokens: 1500, pathPrefix: 'src/__tests__' }).text).toContain('testHelperThatIsNotTheCode');
    expect(renderRepoMap(tags, { budgetTokens: 1500, focus: ['src/__tests__/core.test.ts'] }).text).toContain('testHelperThatIsNotTheCode');
  });

  it('counts a use as object.name() for less than a direct use', async () => {
    const direct = await extractTags('d.ts', 'export function f() { return widget(); }\n');
    const member = await extractTags('m.ts', 'export function f() { return obj.widget(); }\n');
    expect(direct!.refs.widget).toBe(1);
    expect(member!.refs.widget).toBe(0.3);
  });

  it('returns nothing, not an error, for a project with no source', async () => {
    expect(renderRepoMap(new Map(), { budgetTokens: 500 })).toEqual({ text: '', files: 0, symbols: 0, matchedFocus: [] });
  });
});

describe('the persistent index', () => {
  it('reads each source file once, then only what changed', async () => {
    const first = await snapshot();
    expect(first).toMatchObject({ total: 5, indexed: 5, skipped: 0 });
    // A second look at an unchanged project parses nothing: the entries are the very same objects.
    const second = await snapshot();
    for (const [file, tags] of first.tags) expect(second.tags.get(file)).toBe(tags);
    // Touching one file (new content, new mtime) re-reads that file alone.
    await write('src/a.ts', "import { createEngine } from './core';\nexport function runA() { return createEngine(); }\nexport function addedLater() {}\n");
    const future = new Date(Date.now() + 5_000);
    await utimes(path.join(root, 'src/a.ts'), future, future);
    const third = await snapshot();
    expect(third.tags.get('src/a.ts')).not.toBe(first.tags.get('src/a.ts'));
    expect(third.tags.get('src/a.ts')!.defs.map((item) => item.name)).toContain('addedLater');
    expect(third.tags.get('src/core.ts')).toBe(first.tags.get('src/core.ts'));
  });

  it('survives a restart: a new process reads the saved index instead of parsing again', async () => {
    const first = await snapshot();
    dropIndexMemory();
    const again = await snapshot();
    expect(again.indexed).toBe(first.indexed);
    expect(again.tags.get('src/core.ts')!.defs).toEqual(first.tags.get('src/core.ts')!.defs);
  });

  it('forgets a file that was deleted, and reports a partial index when the time budget runs out', async () => {
    await snapshot();
    await rm(path.join(root, 'src/leaf.ts'));
    const after = await snapshot();
    expect(after.tags.has('src/leaf.ts')).toBe(false);
    expect(after.indexed).toBe(4);
    for (let index = 0; index < 30; index += 1) await write(`src/more/m${index}.ts`, `export function more${index}() {}\n`);
    invalidateRepositoryFileCache(root);
    const partial = await refreshIndex(root, await listRepositoryFiles(root), { timeBudgetMs: 0 });
    expect(partial.indexed).toBeLessThan(partial.total);
    const done = await snapshot();
    expect(done.indexed).toBe(done.total);
  });

  it('drops a file the listing still names but the disk no longer has', async () => {
    const listing = await listRepositoryFiles(root);
    await snapshot();
    await rm(path.join(root, 'src/leaf.ts'));
    const after = await refreshIndex(root, listing);
    expect(after.tags.has('src/leaf.ts')).toBe(false);
  });

  it('keeps the index outside the project', async () => {
    await snapshot();
    const { readdir } = await import('node:fs/promises');
    expect((await readdir(root)).sort()).toEqual(['docs', 'src']);
  });
});

describe('a refresh that runs out of time (QA M6)', () => {
  it('says how many files it could not read again, instead of calling an old definition current', async () => {
    const first = await snapshot();
    expect(first.stale).toBe(0);
    await write('src/a.ts', "import { createEngine } from './core';\nexport function renamedRunA() { return createEngine(); }\n// padded\n");
    invalidateRepositoryFileCache(root);
    const late = await refreshIndex(root, await listRepositoryFiles(root), { timeBudgetMs: -1 });
    expect(late.stale).toBe(1);
    expect(late.tags.get('src/a.ts')?.defs.map((def) => def.name)).toContain('runA');
    // With time, it catches up.
    const caughtUp = await snapshot();
    expect(caughtUp.stale).toBe(0);
    expect(caughtUp.tags.get('src/a.ts')?.defs.map((def) => def.name)).toContain('renamedRunA');
  });
});

describe('ranking has a limit (QA M9)', () => {
  it('stops building and iterating when its time is up, and still ranks every file', async () => {
    const files = 6000;
    const tags = new Map<string, import('../tags').FileTags>();
    for (let i = 0; i < files; i += 1) {
      const refs: Record<string, number> = {};
      for (let r = 0; r < 300; r += 1) refs[`symbolNumber_${(i * 7 + r * 13) % 4000}_long`] = 1 + (r % 3);
      tags.set(`src/f${i}.ts`, { defs: [{ name: `symbolNumber_${i % 4000}_long`, kind: 'function', line: 1, signature: 'x' }, { name: `other_${i}_long`, kind: 'function', line: 2, signature: 'y' }], refs });
    }
    const started = Date.now();
    const result = rankFiles({ tags, budgetMs: 50 });
    const took = Date.now() - started;
    expect(took).toBeLessThan(400);
    expect(result.fileRank.size).toBe(files);
  }, 30_000);

  it('gives the same answer as before when there is plenty of time', async () => {
    const { tags } = await snapshot();
    const { fileRank } = rankFiles({ tags, budgetMs: 60_000 });
    const order = [...fileRank.entries()].sort((a, b) => b[1] - a[1]).map(([file]) => file);
    expect(order[0]).toBe('src/core.ts');
  });
});

describe('a saved index that is valid JSON but wrong (QA pass 1 L7)', () => {
  it('re-reads an entry whose tags are missing or malformed instead of failing until the file changes', async () => {
    const first = await snapshot();
    expect(first.tags.has('src/core.ts')).toBe(true);
    // Find the saved index wherever the state folder keeps it, and damage one entry the way a half-written or older file could.
    const { readdir, readFile } = await import('node:fs/promises');
    const find = async (dir: string): Promise<string | null> => {
      for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          const inner = await find(full);
          if (inner) return inner;
        } else if (entry.name === 'tags.json') return full;
      }
      return null;
    };
    const saved = (await find(state)) ?? (await find(root)) ?? '';
    expect(saved).not.toBe('');
    const stored = JSON.parse(await readFile(saved, 'utf8')) as { version: number; files: Record<string, { m: number; s: number; t?: unknown }> };
    delete stored.files['src/core.ts']!.t;
    stored.files['src/a.ts']!.t = { defs: 'nope', refs: null };
    await writeFile(saved, JSON.stringify(stored));
    dropIndexMemory();
    const again = await snapshot();
    expect(again.tags.get('src/core.ts')?.defs.map((def) => def.name)).toContain('createEngine');
    expect(Array.isArray(again.tags.get('src/a.ts')?.defs)).toBe(true);
    // Ranking works on what was loaded.
    expect(() => rankFiles({ tags: again.tags })).not.toThrow();
  });
});

describe('minified and generated files are not parsed (QA pass 1 L1)', () => {
  it('skips a large file made of very long lines at once, and still parses ordinary code', async () => {
    const minified = `${Array.from({ length: 20_000 }, (_, i) => `function f${i}(a,b){return a+b+${i}}`).join(';')};\n`;
    expect(minified.length).toBeGreaterThan(500_000);
    const started = Date.now();
    expect(await extractTags('dist/bundle.min.js', minified)).toBeNull();
    expect(Date.now() - started).toBeLessThan(200);
    const ordinary = Array.from({ length: 2_000 }, (_, i) => `export function f${i}(a: number) { return a + ${i}; }`).join('\n');
    const tags = await extractTags('src/big.ts', ordinary);
    expect(tags?.defs.length).toBeGreaterThan(100);
  });
});
