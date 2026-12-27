import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ToolCall } from '@/lib/agent/providers';
import type { CodeAgentContext } from '@/lib/code-space/runtime/tools/context';
import { reverseInspect, reverseOpen } from '@/lib/code-space/runtime/tools/reverseTools';
import { tempState, writeTree } from './fixtures';

let state: { dir: string; cleanup: () => void };
let work: string;

beforeEach(() => {
  state = tempState();
  work = mkdtempSync(path.join(os.tmpdir(), 'codoptic-note-'));
});

afterEach(() => {
  state.cleanup();
  rmSync(work, { recursive: true, force: true });
});

const call = (name: string, input: Record<string, unknown>): ToolCall => ({ id: name, name, input } as unknown as ToolCall);

describe('a long read with nothing written is told once that claims can be written', () => {
  it('adds the note to the fifteenth read only, and not after a spec was written', async () => {
    const folder = path.join(work, 'long');
    writeTree(folder, { 'app.js': 'fetch("/api/x");\n' });
    const context = { root: work } as unknown as CodeAgentContext;
    const opened = await reverseOpen(call('reverse_open', { path: folder, right: 'own' }), context);
    const id = /Target id: (t_[0-9a-f]{12})/.exec(opened.content)?.[1] ?? '';
    const studied = context as unknown as { reverseReads?: number };
    const notes: boolean[] = [];
    for (let i = 0; i < 16; i += 1) {
      const answer = await reverseInspect(call('reverse_inspect', { target: id, what: 'overview' }), studied);
      notes.push(answer.content.includes('reverse_spec'));
    }
    expect(notes.indexOf(true)).toBe(14);
    expect(notes.filter(Boolean)).toHaveLength(1);
    // A spec written before the threshold means the note is never needed.
    const fresh = { root: work, reverseSpecWritten: true } as unknown as CodeAgentContext;
    for (let i = 0; i < 16; i += 1) await reverseInspect(call('reverse_inspect', { target: id, what: 'overview' }), fresh);
    expect((await reverseInspect(call('reverse_inspect', { target: id, what: 'overview' }), fresh)).content).not.toContain('written no spec');
  });
});
