import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { renameConversation } from '@/lib/code-space/runtime/conversationList';
import { runBefore } from '../earlier';
import { home } from '../inbox';

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sessions-'));
  vi.stubEnv('CODOPTIC_STATE_DIR', dir);
  vi.stubEnv('CODE_SPACE_EVENT_STORE_DIR', path.join(dir, 'events'));
  await fs.mkdir(path.join(dir, '_runs'), { recursive: true });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(dir, { recursive: true, force: true });
});
const write = (runId: string, sessionId: string, startedAt: number, request: string, change = {}) =>
  fs.writeFile(path.join(dir, '_runs', `${runId}.json`), JSON.stringify({ version: 1, runId, sessionId, projectRoot: '/w/fretboard', projectName: 'fretboard', title: request, request, mode: 'code', state: 'done', startedAt, updatedAt: startedAt + 5, tokens: 0, turns: 1, pid: 1, ...change }));

it('lists each conversation once, under the name it was given, by its latest run', async () => {
  await write('r1', 'one', 10, 'Find gaps');
  await write('r2', 'one', 20, 'Now fix them');
  await write('r3', 'two', 15, 'Add a theme');
  await write('r4', 'three', 40, 'One try of several', { comparisonId: 'c1' });
  await renameConversation('one', 'fb-gaps');
  const view = await home();
  expect(view.sessions.map(({ sessionId, runId, title }) => [sessionId, runId, title])).toEqual([['one', 'r2', 'fb-gaps'], ['two', 'r3', 'Add a theme']]);
  expect(view.runs.find((run) => run.runId === 'r2')).toMatchObject({ title: 'fb-gaps', earlier: true });
  expect(view.runs.find((run) => run.runId === 'r3')?.earlier).toBeUndefined();
});

it('reads the run before, one at a time, back to the first', async () => {
  await write('r1', 'one', 10, 'Find gaps');
  await write('r2', 'one', 20, 'Now fix them');
  await write('r3', 'one', 30, 'And test');
  await write('x', 'two', 25, 'Another conversation');
  const second = await runBefore('r3');
  expect(second).toMatchObject({ runId: 'r2', more: true });
  expect(second?.items[0]).toMatchObject({ kind: 'you', text: 'Now fix them' });
  expect(await runBefore('r2')).toMatchObject({ runId: 'r1', more: false });
  expect(await runBefore('r1')).toBeNull();
  expect(await runBefore('gone')).toBeNull();
});
