import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ToolCall } from '@/lib/agent/providers';
import type { CodeAgentContext } from '@/lib/code-space/runtime/tools/context';
import { reverseFieldRefusal, reverseInspect, reverseOpen } from '@/lib/code-space/runtime/tools/reverseTools';
import { tempState, writeTree } from './fixtures';

let state: { dir: string; cleanup: () => void };
let work: string;

beforeEach(() => {
  state = tempState();
  work = mkdtempSync(path.join(os.tmpdir(), 'codoptic-search-'));
});

afterEach(() => {
  state.cleanup();
  rmSync(work, { recursive: true, force: true });
});

const call = (name: string, input: Record<string, unknown>): ToolCall => ({ id: `${name}-1`, name, input } as unknown as ToolCall);
const ctx = (): CodeAgentContext => ({ root: work }) as unknown as CodeAgentContext;

describe('a search does not say nothing matches when the cap dropped facts', () => {
  it('searches the text for a string the cap dropped, and says where it was found', async () => {
    const folder = path.join(work, 'capped');
    const many = Array.from({ length: 400 }, (_, i) => `const s${i} = "the quick brown fox number ${i}";`).join('\n');
    writeTree(folder, { 'big.js': `${many}\nconst late = "the needle is in the late string";` });
    const opened = await reverseOpen(call('reverse_open', { path: folder, right: 'own' }), ctx());
    const id = /Target id: (t_[0-9a-f]{12})/.exec(opened.content)?.[1] ?? '';
    expect(id).not.toBe('');
    const found = await reverseInspect(call('reverse_inspect', { target: id, what: 'strings', query: 'needle' }), {});
    expect(found.content).not.toContain('Nothing matches.');
    expect(found.content).toContain('the needle is in the late string');
    expect(found.content).toContain('big.js');
  });

  it('keeps the search of facts that were kept, with no text search when nothing was dropped', async () => {
    const folder = path.join(work, 'small');
    writeTree(folder, { 'a.js': 'const s = "the quick brown fox";' });
    const opened = await reverseOpen(call('reverse_open', { path: folder, right: 'own' }), ctx());
    const id = /Target id: (t_[0-9a-f]{12})/.exec(opened.content)?.[1] ?? '';
    const none = await reverseInspect(call('reverse_inspect', { target: id, what: 'strings', query: 'absent-word' }), {});
    expect(none.content).toContain('Nothing matches.');
    expect(none.content).not.toContain('text search');
  });
});

describe('a reverse tool refuses a field it does not have, and names the fields it has', () => {
  it('refuses an unknown key with the fields listed, and lets the known ones through', () => {
    const wrong = reverseFieldRefusal(call('reverse_inspect', { target: 't_000000000000', aspect: 'string: worktree' }));
    expect(wrong?.isError).toBe(true);
    expect(wrong?.recoverable).toBe(true);
    expect(wrong?.content).toContain('"aspect"');
    expect(wrong?.content).toContain('target, what, query, page');
    expect(reverseFieldRefusal(call('reverse_inspect', { target: 't_000000000000', what: 'strings', query: 'x' }))).toBeUndefined();
    expect(reverseFieldRefusal(call('reverse_read', { target: 't_000000000000', file: 'a.js', startLine: 200 }))?.content).toContain('"startLine"');
  });
});
