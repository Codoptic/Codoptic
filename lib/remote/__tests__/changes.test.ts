// @vitest-environment node
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ root: '', live: false, events: [] as Array<{ type: string; payload: unknown }> }));
vi.mock('@/lib/code-space/runtime', () => ({ getEventStore: () => ({ list: async () => state.events }) }));
vi.mock('@/lib/code-space/runtime/runIndex', () => ({ readRunRecord: async () => ({ runId: 'r', projectName: 'p', projectRoot: state.root }) }));
vi.mock('@/lib/code-space/runtime/pendingValidation', () => ({ loadPendingValidation: async () => null }));
vi.mock('../inbox', () => ({ isLive: () => state.live }));

import { changesOf, setFileChange, standing } from '../changes';

const applied = (filePath: string, beforeContent: string, afterContent: string, deleted?: boolean) => ({ type: 'page.event', payload: { type: 'file_applied', filePath, beforeContent, afterContent, deleted } });
const at = (file: string) => path.join(state.root, file);

beforeEach(() => {
  state.root = mkdtempSync(path.join(process.cwd(), '.tmp-code-space-phone-'));
  process.env.CODOPTIC_STATE_DIR = path.join(state.root, '.state');
  state.live = false;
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
