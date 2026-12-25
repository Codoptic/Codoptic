import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { invalidateRepositoryFileCache } from '../repoMap';
import { ToolExecutor } from '../toolExecutor';
import { searchRegex, windowAt } from '../tools/readTools';
import type { CodeAgentContext } from '../tools/context';

// Findings of a search-tool audit against ripgrep / Claude Code Grep and Glob behaviour.
let dir = '';
const write = (rel: string, body: string) => {
  mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  writeFileSync(path.join(dir, rel), body);
};
const tool = (name: string, input: Record<string, unknown>) =>
  new ToolExecutor().execute({ id: name, name, input }, { root: dir, artifacts: new Map(), emitRuntime: async () => undefined } as unknown as CodeAgentContext);

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'search-tools-'));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  invalidateRepositoryFileCache();
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  invalidateRepositoryFileCache();
});

describe('search_text', () => {
  it('shows the lines when no mode is given and they are few, and counts when they are many or asked for', async () => {
    write('a.ts', 'one\nconst pool = 1;\nthree\n');
    write('b.ts', 'pool\n'.repeat(60));
    expect((await tool('search_text', { query: 'pool', path: 'a.ts' })).content).toBe('a.ts:2:const pool = 1;');
    expect((await tool('search_text', { query: 'pool', path: 'a.ts', mode: 'files' })).content).toBe('a.ts (1)');
    expect((await tool('search_text', { query: 'pool' })).content).toMatch(/b\.ts \(60\)/);
  });

  it('never returns the contents of a secrets file', async () => {
    write('config/secrets.json', '{"token": "MARKER_VALUE"}');
    write('src/a.ts', 'export const MARKER_VALUE = 1;\n');
    const content = await tool('search_text', { query: 'MARKER_VALUE', mode: 'content' });
    expect(content.content).toContain('src/a.ts');
    expect(content.content).not.toContain('secrets.json');
    const files = await tool('search_text', { query: 'MARKER_VALUE' });
    expect(files.content).not.toContain('secrets.json');
  });

  it('finds text with regex characters literally when the regex matches nothing', async () => {
    write('src/a.ts', 'call foo(1) here\n');
    const result = await tool('search_text', { query: 'foo(1)', mode: 'content' });
    expect(result.content).toContain('src/a.ts');
    expect(result.content).toContain('literal-text matches');
  });

  it('searches an invalid regex as literal text and says so', async () => {
    write('src/a.ts', 'value = foo(\n');
    const result = await tool('search_text', { query: 'foo(', mode: 'content' });
    expect(result.content).toContain('src/a.ts');
    expect(result.content).toContain('not a valid regex');
  });

  it('includes hidden files and leaves out gitignored ones', async () => {
    write('.github/workflows/ci.yml', 'run: HIDDENMARK\n');
    write('.gitignore', 'generated/\n');
    write('generated/out.ts', 'HIDDENMARK\n');
    const result = await tool('search_text', { query: 'HIDDENMARK' });
    expect(result.content).toContain('.github/workflows/ci.yml');
    expect(result.content).not.toContain('generated/out.ts');
  });

  it('limits the search to path', async () => {
    write('src/a.ts', 'needle\n');
    write('src/b.ts', 'needle\n');
    const result = await tool('search_text', { query: 'needle', path: 'src/a.ts' });
    expect(result.content).toContain('src/a.ts');
    expect(result.content).not.toContain('src/b.ts');
    const missing = await tool('search_text', { query: 'needle', path: 'nope' });
    expect(missing.isError).toBe(true);
  });

  it('says when matches were capped', async () => {
    write('src/big.ts', 'hit\n'.repeat(500));
    const result = await tool('search_text', { query: 'hit' });
    expect(result.content).toContain('src/big.ts (80+)');
    expect(result.content).toMatch(/at most 80 matches/);
  });

  it('shows the match inside a very long line', async () => {
    write('src/min.js', `${'a'.repeat(2500)}NEEDLE${'b'.repeat(500)}\n`);
    const result = await tool('search_text', { query: 'NEEDLE', mode: 'content' });
    expect(result.content).toContain('NEEDLE');
    expect(windowAt(`${'x'.repeat(1000)}MATCH`, 1000)).toContain('MATCH');
  });
});

describe('search_text options', () => {
  const rows = (text: string) => text.split('\n').filter((line) => line.startsWith('src/'));

  it('mode count lists match counts, most matches first', async () => {
    write('src/a.ts', 'hit\nhit\nhit\n');
    write('src/b.ts', 'hit\n');
    const result = await tool('search_text', { query: 'hit', mode: 'count' });
    expect(result.content.split('\n').filter(Boolean).slice(0, 2)).toEqual(['src/a.ts: 3', 'src/b.ts: 1']);
  });

  it('headLimit caps the results and says how to fetch the next page', async () => {
    for (const name of ['a', 'b', 'c', 'd', 'e']) write(`src/${name}.ts`, 'hit\n');
    const result = await tool('search_text', { query: 'hit', headLimit: 2 });
    expect(rows(result.content)).toHaveLength(2);
    expect(result.content).toContain('… 3 more results. Call again with offset=2 to continue.');
  });

  it('offset pages through every result and the last page has no more-results line', async () => {
    for (const name of ['a', 'b', 'c', 'd', 'e']) write(`src/${name}.ts`, 'hit\n');
    const seen: string[] = [];
    for (let offset = 0; offset < 5; offset += 2) {
      const page = await tool('search_text', { query: 'hit', headLimit: 2, offset });
      seen.push(...rows(page.content));
    }
    expect(seen).toHaveLength(5);
    expect(new Set(seen).size).toBe(5);
    const last = await tool('search_text', { query: 'hit', headLimit: 2, offset: 4 });
    expect(rows(last.content)).toHaveLength(1);
    expect(last.content).not.toContain('more results');
  });

  it('multiline lets a pattern match across two lines', async () => {
    write('src/m.ts', 'alpha\nbeta\n');
    const result = await tool('search_text', { query: 'alpha\\s+beta', multiline: true, mode: 'content' });
    expect(result.content).toContain('src/m.ts');
    expect(result.content).toContain('alpha');
    expect(result.content).toContain('beta');
    const singleLine = await tool('search_text', { query: 'alpha\\s+beta', mode: 'content' });
    expect(singleLine.content).not.toContain('src/m.ts');
  });

  it('multiline lets . cross a line break', async () => {
    write('src/m.ts', 'open\nclose\n');
    const result = await tool('search_text', { query: 'open.close', multiline: true, mode: 'files' });
    expect(result.content).toContain('src/m.ts');
  });

  it('fileType searches only that language', async () => {
    write('src/a.ts', 'needle\n');
    write('scripts/b.py', 'needle\n');
    const result = await tool('search_text', { query: 'needle', fileType: 'ts' });
    expect(result.content).toContain('src/a.ts');
    expect(result.content).not.toContain('b.py');
  });

  it('refuses a fileType that is not letters and digits', async () => {
    write('src/a.ts', 'needle\n');
    const result = await tool('search_text', { query: 'needle', fileType: 'ts --pre=/bin/sh' });
    expect(result.isError).toBe(true);
    expect(result.recoverable).toBe(true);
  });

  it('treats a pattern that starts with --pre= as text, never as an rg option', async () => {
    write('src/p.ts', 'run --pre=/bin/sh now\n');
    const result = await tool('search_text', { query: '--pre=/bin/sh', mode: 'content' });
    expect(result.isError).not.toBe(true);
    expect(result.content).toContain('src/p.ts');
  });

  it('the in-process fallback compiles multiline with the s and m flags', () => {
    expect(searchRegex('a.b', true, false, true)?.flags).toMatch(/s/);
    expect(searchRegex('a.b', true, false, true)?.flags).toMatch(/m/);
    expect(searchRegex('a.b', true, false)?.flags).not.toMatch(/[sm]/);
  });
});

describe('paging past the end (QA L4)', () => {
  it('does not call a capped list the total', async () => {
    const { pageResults } = await import('../tools/readTools');
    const capped = pageResults(Array.from({ length: 5000 }, (_, i) => `r${i}`), { headLimit: 10, offset: 6000, explicit: true });
    expect(capped.moreLine).toMatch(/at least 5000/);
    const small = pageResults(['a', 'b'], { headLimit: 10, offset: 6000, explicit: true });
    expect(small.moreLine).toBe('No results at offset 6000: the search has 2 in total.');
  });

  it('says "at least" for a list that stopped at the default cap of 80 (QA2 F6)', async () => {
    const { pageResults, searchPage } = await import('../tools/readTools');
    const eighty = Array.from({ length: 80 }, (_, i) => `r${i}`);
    // A search that stopped at its own ceiling: the ceiling is named by the caller.
    expect(pageResults(eighty, searchPage({ offset: 100 }), 80).moreLine).toMatch(/at least 80/);
    // The same 80 results from a search that could have gone on to 5,000 are a real total.
    expect(pageResults(eighty, searchPage({ offset: 100 })).moreLine).toBe('No results at offset 100: the search has 80 in total.');
  });
});

describe('search_text options in the in-process fallback', () => {
  // With PATH empty, ripgrep cannot start and the search falls back to the in-process matcher.
  const savedPath = process.env.PATH;
  beforeEach(() => {
    process.env.PATH = '';
  });
  afterEach(() => {
    process.env.PATH = savedPath;
  });

  it('count mode sorts by count and pages with offset', async () => {
    write('src/a.ts', 'hit\nhit\nhit\n');
    write('src/b.ts', 'hit\n');
    write('src/c.ts', 'hit\nhit\n');
    const all = await tool('search_text', { query: 'hit', mode: 'count' });
    expect(all.content.split('\n').filter(Boolean)).toEqual(['src/a.ts: 3', 'src/c.ts: 2', 'src/b.ts: 1']);
    const page = await tool('search_text', { query: 'hit', mode: 'count', headLimit: 1, offset: 1 });
    expect(page.content).toContain('src/c.ts: 2');
    expect(page.content).toContain('… 1 more results. Call again with offset=2 to continue.');
  });

  it('multiline matches across two lines', async () => {
    write('src/m.ts', 'alpha\nbeta\n');
    const result = await tool('search_text', { query: 'alpha\\s+beta', multiline: true, mode: 'files' });
    expect(result.content).toContain('src/m.ts');
  });

  it('counts every match of a multiline pattern in a file, as ripgrep does, not one per file (QA M5)', async () => {
    write('src/a.ts', 'needle 1\nneedle 2\nneedle 3\n');
    const result = await tool('search_text', { query: 'needle\\s\\d', multiline: true, mode: 'count' });
    expect(result.content).toContain('src/a.ts: 3');
  });

  it('says that fileType is ignored', async () => {
    write('src/a.ts', 'needle\n');
    const result = await tool('search_text', { query: 'needle', fileType: 'ts' });
    expect(result.content).toContain('src/a.ts');
    expect(result.content).toContain('fileType "ts" is ignored');
  });
});

describe('glob and list_files', () => {
  it('glob leaves out gitignored files', async () => {
    write('.gitignore', 'ignored.ts\ngenerated/\n');
    write('src/a.ts', '');
    write('ignored.ts', '');
    write('generated/out.ts', '');
    const result = await tool('glob', { pattern: '**/*.ts' });
    expect(result.content).toContain('src/a.ts');
    expect(result.content).not.toContain('ignored.ts');
    expect(result.content).not.toContain('generated/out.ts');
  });

  it('list_files says when a recursive listing was cut', async () => {
    for (let i = 0; i < 520; i += 1) write(`src/f${i}.ts`, '');
    const result = await tool('list_files', { path: 'src', recursive: true });
    expect(result.content).toContain('showing 500 of 520 files');
  });
});

describe('search_text in the in-process fallback: size and column limits are stated or removed (QA pass 1 L2, L3, L5)', () => {
  const savedPath = process.env.PATH;
  beforeEach(() => {
    process.env.PATH = '';
  });
  afterEach(() => {
    process.env.PATH = savedPath;
  });

  it('finds a match far to the right of a very long line (the fallback cut each line at 4,000 characters)', async () => {
    write('src/long.ts', `${'x'.repeat(9_000)} NEEDLE_FAR_RIGHT\n`);
    const result = await tool('search_text', { query: 'NEEDLE_FAR_RIGHT', mode: 'files' });
    expect(result.content).toContain('src/long.ts');
  });

  it('says how many files were too large to search, instead of skipping them silently', async () => {
    write('src/small.ts', 'const a = 1;\n');
    write('src/huge.ts', `${'// padding line\n'.repeat(14_000)}const HUGE_NEEDLE = 1;\n`);
    const result = await tool('search_text', { query: 'HUGE_NEEDLE', mode: 'files' });
    expect(result.content).toMatch(/No matches/);
    expect(result.content).toMatch(/1 file.*too large.*not searched/i);
  });

  it('pages in the same order as ripgrep (by path, folder by folder), so switching paths cannot overlap or skip', async () => {
    write('a.txt', 'hit\n');
    write('a/b.txt', 'hit\n');
    write('a-b.txt', 'hit\n');
    write('b/c.txt', 'hit\n');
    const all = await tool('search_text', { query: 'hit', mode: 'files', headLimit: 10, offset: 0 });
    const names = all.content.split('\n').filter((line) => /\.txt/.test(line)).map((line) => line.split(' ')[0]);
    // ripgrep --sort path: a.txt, a/b.txt, a-b.txt, b/c.txt ("a" sorts before "a-b.txt" and "a.txt" inside the folder listing).
    expect(names).toEqual(['a/b.txt', 'a-b.txt', 'a.txt', 'b/c.txt']);
  });
});

describe('search_text with ripgrep: a miss says which files are never searched (QA pass 1 L2)', () => {
  it('names the 1 MB limit when nothing matched', async () => {
    write('src/small.ts', 'const a = 1;\n');
    const result = await tool('search_text', { query: 'NOT_ANYWHERE_AT_ALL', mode: 'files' });
    expect(result.content).toMatch(/No matches/);
    expect(result.content).toMatch(/1 MB/);
  });
});
