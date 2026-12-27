import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ToolCall } from '@/lib/agent/providers';
import type { CodeAgentContext } from '@/lib/code-space/runtime/tools/context';
import { reverseOpen, reverseTrace } from '@/lib/code-space/runtime/tools/reverseTools';
import { traceTerm } from '../trace';
import { recordFor, tempState, writeTree } from './fixtures';

let state: { dir: string; cleanup: () => void };
let work: string;

beforeEach(() => {
  state = tempState();
  work = mkdtempSync(path.join(os.tmpdir(), 'codoptic-rank-'));
});

afterEach(() => {
  state.cleanup();
  rmSync(work, { recursive: true, force: true });
});

/** A file of key and text pairs, as translations are shipped, with more hits than the code has. */
const dictionary = (): string =>
  `export default {\n${Array.from({ length: 60 }, (_, i) => `  "session.location.item${i}": "Choose a worktree option ${i}",`).join('\n')}\n};\n`;

describe('dictionaries of texts rank after code, judged by their shape', () => {
  it('ranks the code file first even when the dictionary has more hits', () => {
    const folder = path.join(work, 'rank');
    writeTree(folder, { 'zz/strings.js': dictionary(), 'app/session.js': 'function createWorktree(){ return fail("Failed to create worktree"); }\n' });
    const result = traceTerm(recordFor(folder, 'folder'), 'worktree');
    expect(result.filesWithHits[0]?.file).toBe('app/session.js');
    expect(result.filesWithHits.find((f) => f.file === 'zz/strings.js')?.hits).toBe(60);
  });

  it('ranks a big bundle whose hits are mostly translations after a file with code hits', () => {
    const folder = path.join(work, 'bundle');
    const pairs = Array.from({ length: 60 }, (_, i) => `"session.location.item${i}":\`Choose a worktree option ${i}\``).join(',');
    const code = Array.from({ length: 400 }, (_, i) => `function f${i}(a){return a+${i}*2}`).join(';');
    writeTree(folder, { 'out/main.js': `var t={${pairs}};${code};function createWorktree(){return 1}\n`, 'app/session.js': 'function createWorktree(){ return fail("Failed to create worktree"); }\nfunction again(){ return "worktree"; }\n' });
    const result = traceTerm(recordFor(folder, 'folder'), 'worktree');
    expect(result.filesWithHits[0]?.file).toBe('app/session.js');
    const bundle = result.filesWithHits.find((f) => f.file === 'out/main.js');
    expect(bundle?.hits).toBe(61);
    expect(result.shown.filter((hit) => hit.fact.where.startsWith('out/main.js:'))[0]?.text).toContain('createWorktree');
  });

  it('keeps the best-place line at the end when the list of other files is long', async () => {
    const folder = path.join(work, 'long-list');
    const files: Record<string, string> = { 'app/session.js': 'function createWorktree(){ return 1; }\n' };
    for (let i = 0; i < 60; i += 1) files[`pages/${'long-folder-name-'.repeat(6)}${i}/module-${i}.js`] = `var a = worktree${i}; var b = worktree${i}; var c = worktree${i}; var d = worktree${i};\n`;
    writeTree(folder, files);
    const opened = await reverseOpen({ id: 'o', name: 'reverse_open', input: { path: folder, right: 'own' } } as unknown as ToolCall, { root: work } as unknown as CodeAgentContext);
    const id = /Target id: (t_[0-9a-f]{12})/.exec(opened.content)?.[1] ?? '';
    const answer = await reverseTrace({ id: 't', name: 'reverse_trace', input: { target: id, term: 'worktree' } } as unknown as ToolCall, {});
    expect(answer.content).toContain('Not shown:');
    expect(answer.content).toContain('and 49 more files');
    // The best place is the file with the most app hits, here one of the four-hit files.
    expect(answer.content.trimEnd().split('\n').pop()).toMatch(new RegExp(`^Best place: reverse_read \\{"target":"${id}","file":"pages/[^"]+","near":"worktree"\\}$`));
  });

  it('ends the answer with a ready reverse_read call for the best place', async () => {
    const folder = path.join(work, 'answer');
    writeTree(folder, { 'zz/strings.js': dictionary(), 'app/session.js': 'function createWorktree(){ return fail("Failed to create worktree"); }\n' });
    const opened = await reverseOpen({ id: 'o', name: 'reverse_open', input: { path: folder, right: 'own' } } as unknown as ToolCall, { root: work } as unknown as CodeAgentContext);
    const id = /Target id: (t_[0-9a-f]{12})/.exec(opened.content)?.[1] ?? '';
    const answer = await reverseTrace({ id: 't', name: 'reverse_trace', input: { target: id, term: 'worktree' } } as unknown as ToolCall, {});
    const last = answer.content.trimEnd().split('\n').pop() ?? '';
    expect(last).toBe(`Best place: reverse_read {"target":"${id}","file":"app/session.js","near":"worktree"}`);
  });
});

describe('a translation whose text has an apostrophe is still a translation', () => {
  it('counts a key and text pair in backticks, even with an apostrophe in the text', () => {
    const folder = path.join(work, 'apostrophe');
    const pairs = Array.from({ length: 30 }, (_, i) => `"session.note.n${i}":\`Can't find the worktree ${i}\``).join(',');
    writeTree(folder, { 'i18n/en.js': `var t={${pairs}};\n`, 'app/code.js': 'function run(){ return worktreeOpen(); }\n' });
    const result = traceTerm(recordFor(folder, 'folder'), 'worktree');
    expect(result.filesWithHits[0]?.file).toBe('app/code.js');
    expect(result.filesWithHits.find((f) => f.file === 'i18n/en.js')?.dictionary).toBe(true);
  });
});
