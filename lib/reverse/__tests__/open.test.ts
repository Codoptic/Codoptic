import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ToolCall } from '@/lib/agent/providers';
import type { CodeAgentContext } from '@/lib/code-space/runtime/tools/context';
import { reverseOpen } from '@/lib/code-space/runtime/tools/reverseTools';
import { tempState, writeTree } from './fixtures';

let state: { dir: string; cleanup: () => void };
let work: string;

beforeEach(() => {
  state = tempState();
  work = mkdtempSync(path.join(os.tmpdir(), 'codoptic-open-'));
});

afterEach(() => {
  state.cleanup();
  rmSync(work, { recursive: true, force: true });
});

const call = (input: Record<string, unknown>): ToolCall => ({ id: 'open-1', name: 'reverse_open', input } as unknown as ToolCall);

describe('opening a target loads the reverse family and says the order', () => {
  it('loads every reverse tool in the same turn, and gives one real example call for each step', async () => {
    const folder = path.join(work, 'Demo');
    writeTree(folder, { 'package.json': JSON.stringify({ name: 'demo', main: 'dist/main.js' }), 'dist/main.js': 'fetch("/api/real");\n' });
    const context = { root: work } as unknown as CodeAgentContext;
    const result = await reverseOpen(call({ path: folder, right: 'own' }), context);
    const id = /Target id: (t_[0-9a-f]{12})/.exec(result.content)?.[1] ?? '';
    expect(id).not.toBe('');
    for (const name of ['reverse_inspect', 'reverse_trace', 'reverse_read', 'reverse_spec']) expect(context.loadedTools?.has(name)).toBe(true);
    expect(result.content).toMatch(/Order: reverse_inspect .* reverse_trace .* reverse_read .* reverse_spec/);
    expect(result.content).toContain(`reverse_read {"target":"${id}","file":"dist/main.js"`);
    expect(result.content).toContain(`reverse_inspect {"target":"${id}","what":"overview"}`);
  });
});
