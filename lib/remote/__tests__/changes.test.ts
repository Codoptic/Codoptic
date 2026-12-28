// @vitest-environment node
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ root: '', live: false, events: [] as Array<{ type: string; payload: unknown }>, pending: null as null | { runId: string; sessionId: string; projectRoot: string; projectName: string; prompt: string; instructionPaths: string[]; isGit: boolean; unifiedDiff: string; createdAt: number; proposed?: boolean; files: Array<{ path: string; beforeContent: string; afterContent: string; deleted: boolean; existedBefore: boolean; hunkStatus?: Record<string, 'accepted' | 'rejected'> }> } }));
vi.mock('@/lib/code-space/runtime', () => ({ getEventStore: () => ({ list: async () => state.events }) }));
vi.mock('@/lib/code-space/runtime/runIndex', () => ({ readRunRecord: async () => ({ runId: 'r', projectName: 'p', projectRoot: state.root }) }));
vi.mock('@/lib/code-space/runtime/pendingValidation', () => ({
  loadPendingValidation: async () => state.pending,
  savePendingValidation: async (record: typeof state.pending) => { state.pending = record; },
}));
vi.mock('../inbox', () => ({ isLive: () => state.live }));

import { changesOf, setFileChange, setHunkChange, standing } from '../changes';

const applied = (filePath: string, beforeContent: string, afterContent: string, deleted?: boolean) => ({ type: 'page.event', payload: { type: 'file_applied', filePath, beforeContent, afterContent, deleted } });
const at = (file: string) => path.join(state.root, file);

beforeEach(() => {
  state.root = mkdtempSync(path.join(process.cwd(), '.tmp-code-space-phone-'));
  process.env.CODOPTIC_STATE_DIR = path.join(state.root, '.state');
  state.live = false;
  state.pending = null;
  state.events = [applied('a.txt', 'one', 'two'), applied('a.txt', 'two', 'three'), { type: 'file.created', payload: { path: 'new.txt' } }, applied('new.txt', '', 'made')];
  writeFileSync(at('a.txt'), 'three');
  writeFileSync(at('new.txt'), 'made');
});

const stateDir = process.env.CODOPTIC_STATE_DIR;
afterEach(() => {
  rmSync(state.root, { recursive: true, force: true });
  if (stateDir === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = stateDir;
});

describe('undoing one file from the phone', () => {
  it('goes back to before the first edit, and forward again', async () => {
    expect(await setFileChange('r', 'a.txt', true)).toMatchObject({ ok: true, said: expect.stringMatching(/Undone/) });
    expect(readFileSync(at('a.txt'), 'utf8')).toBe('one');
    expect(readFileSync(at('new.txt'), 'utf8')).toBe('made');
    expect(await setFileChange('r', 'a.txt', false)).toMatchObject({ ok: true });
    expect(readFileSync(at('a.txt'), 'utf8')).toBe('three');
  });

  it('removes a file the run made', async () => {
    await setFileChange('r', 'new.txt', true);
    expect(existsSync(at('new.txt'))).toBe(false);
    const { files } = await changesOf('r');
    expect(await standing(state.root, 'new.txt', files.get('new.txt')!)).toBe('undone');
  });

  it('never touches newer work, a running agent’s files, or a file the run did not change', async () => {
    writeFileSync(at('a.txt'), 'the person typed this');
    expect(await setFileChange('r', 'a.txt', true)).toMatchObject({ ok: false, code: 'moved_on' });
    expect(readFileSync(at('a.txt'), 'utf8')).toBe('the person typed this');
    expect(await setFileChange('r', '../outside.txt', true)).toMatchObject({ ok: false, code: 'gone' });
    state.live = true;
    expect(await setFileChange('r', 'new.txt', true)).toMatchObject({ ok: false, code: 'working' });
    expect(existsSync(at('new.txt'))).toBe(true);
  });
});

describe('keeping or undoing one file while the changes still wait', () => {
  beforeEach(() => {
    writeFileSync(at('a.txt'), 'one');
    writeFileSync(at('b.txt'), 'keep-me');
    state.pending = {
      runId: 'r', sessionId: 's', projectRoot: state.root, projectName: 'p', prompt: 'fix', instructionPaths: [], isGit: false, unifiedDiff: '', createdAt: 1, proposed: true,
      files: [
        { path: 'a.txt', beforeContent: 'one', afterContent: 'two', deleted: false, existedBefore: true },
        { path: 'b.txt', beforeContent: 'keep-me', afterContent: 'kept', deleted: false, existedBefore: true },
      ],
    };
  });

  it('writes only the file that was kept, and leaves the other waiting', async () => {
    expect(await setFileChange('r', 'a.txt', false)).toMatchObject({ ok: true, said: expect.stringMatching(/Kept/) });
    expect(readFileSync(at('a.txt'), 'utf8')).toBe('two');
    expect(readFileSync(at('b.txt'), 'utf8')).toBe('keep-me');
    expect(state.pending?.files.map((file) => file.path)).toEqual(['a.txt', 'b.txt']);
    const { files, waiting } = await changesOf('r');
    expect(waiting).toBe(true);
    expect(await standing(state.root, 'a.txt', files.get('a.txt')!)).toBe('changed');
    expect(await standing(state.root, 'b.txt', files.get('b.txt')!)).toBe('undone');
  });

  it('drops one waiting file and leaves the other for Keep and check', async () => {
    expect(await setFileChange('r', 'a.txt', true)).toMatchObject({ ok: true, said: expect.stringMatching(/Undone/) });
    expect(readFileSync(at('a.txt'), 'utf8')).toBe('one');
    expect(state.pending?.files.map((file) => file.path)).toEqual(['b.txt']);
    expect(readFileSync(at('b.txt'), 'utf8')).toBe('keep-me');
  });
});

describe('keeping or undoing one part of a change', () => {
  const lines = Array.from({ length: 40 }, (_, i) => `line ${i}`);
  const before = `${lines.join('\n')}\n`;
  const after = before.replace('line 3\n', 'three\n').replace('line 30\n', 'thirty\n');

  beforeEach(() => {
    writeFileSync(at('a.txt'), before);
    state.pending = {
      runId: 'r', sessionId: 's', projectRoot: state.root, projectName: 'p', prompt: 'fix', instructionPaths: [], isGit: false, unifiedDiff: '', createdAt: 1, proposed: true,
      files: [{ path: 'a.txt', beforeContent: before, afterContent: after, deleted: false, existedBefore: true }],
    };
  });

  it('writes only the part that was kept, and leaves the other waiting', async () => {
    expect(await setHunkChange('r', 'a.txt', 'hunk:1', false)).toMatchObject({ ok: true, said: expect.stringMatching(/kept/) });
    expect(readFileSync(at('a.txt'), 'utf8')).toBe(before.replace('line 30\n', 'thirty\n'));
    expect(state.pending?.files[0]?.hunkStatus).toEqual({ 'hunk:1': 'accepted' });
    const { files } = await changesOf('r');
    expect(await standing(state.root, 'a.txt', files.get('a.txt')!)).toBe('partial');
  });

  it('drops one part and leaves the other for Keep and check', async () => {
    expect(await setHunkChange('r', 'a.txt', 'hunk:0', true)).toMatchObject({ ok: true, said: expect.stringMatching(/undone/) });
    expect(readFileSync(at('a.txt'), 'utf8')).toBe(before);
    expect(state.pending?.files[0]?.hunkStatus).toEqual({ 'hunk:0': 'rejected' });
  });
});
