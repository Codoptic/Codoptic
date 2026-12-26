import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { asListed, moveConversations, removeConversations, renameConversation } from '../conversationList';
import type { RunIndexRecord } from '../runIndex';

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'list-'));
  vi.stubEnv('CODOPTIC_STATE_DIR', dir);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(dir, { recursive: true, force: true });
});
const run = (sessionId: string, change: Partial<RunIndexRecord> = {}) => ({ sessionId, title: sessionId, projectRoot: '/w/a', projectName: 'a', state: 'done', startedAt: 10, ...change }) as RunIndexRecord;

it('keeps a removed conversation away until it works again', async () => {
  await removeConversations(['one'], 50);
  expect((await asListed([run('one'), run('two')])).map((item) => item.sessionId)).toEqual(['two']);
  expect(await asListed([run('one', { startedAt: 60 })])).toHaveLength(1);
  expect(await asListed([run('one', { state: 'working' })])).toHaveLength(1);
});

it('keeps every one of several changes sent together', async () => {
  await Promise.all([removeConversations(['one'], 50), renameConversation('two', 'Better name'), removeConversations(['three'], 50)]);
  expect((await asListed([run('one'), run('two'), run('three')])).map((item) => item.title)).toEqual(['Better name']);
});

it('follows a folder that was renamed more than once, also back to its first name', async () => {
  await moveConversations('/w/a', '/w/b');
  await moveConversations('/w/b', '/w/c');
  expect((await asListed([run('one'), run('two', { projectRoot: '/w/b' })])).map((item) => [item.projectRoot, item.projectName])).toEqual([['/w/c', 'c'], ['/w/c', 'c']]);
  await moveConversations('/w/c', '/w/a');
  expect((await asListed([run('one'), run('two', { projectRoot: '/w/b' })])).map((item) => item.projectRoot)).toEqual(['/w/a', '/w/a']);
});
