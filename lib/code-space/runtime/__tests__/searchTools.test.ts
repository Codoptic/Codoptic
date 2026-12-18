import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { invalidateRepositoryFileCache } from '../repoMap';
import { ToolExecutor } from '../toolExecutor';
import { windowLongLine } from '../tools/readTools';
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
    expect(windowLongLine(`${'x'.repeat(1000)}MATCH`, /MATCH/)).toContain('MATCH');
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
