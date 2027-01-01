import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { asListed, givenName, moveConversations, nameConversation, onConversationListChange, removeConversations, renameConversation } from '../conversationList';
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

it('gives every run of a conversation one name: the given one, or else what it was first asked', async () => {
  const runs = [run('one', { startedAt: 30, request: 'Now fix the tests' }), run('one', { startedAt: 10, request: 'GAPS:\n\n1. Find what is missing' }), run('two', { startedAt: 20, request: 'Add a theme switch' })];
  expect((await asListed(runs)).map((item) => item.title)).toEqual(['GAPS: Find what is missing', 'GAPS: Find what is missing', 'Add a theme switch']);
  await renameConversation('one', 'fb-gaps');
  expect((await asListed(runs)).map((item) => item.title)).toEqual(['fb-gaps', 'fb-gaps', 'Add a theme switch']);
});

it('uses the short name made for a conversation, but never over one the person gave', async () => {
  await nameConversation('one', 'Three Step List');
  expect((await asListed([run('one', { request: 'Build a small to-do list in three steps' })]))[0]!.title).toBe('Three Step List');
  expect(await givenName('one')).toBe('Three Step List');
  await renameConversation('one', 'My list');
  await nameConversation('one', 'Another Short Name');
  expect((await asListed([run('one')]))[0]!.title).toBe('My list');
  expect(await givenName('one')).toBe('My list');
});

it('tells who listens when the list changes', async () => {
  const heard = vi.fn();
  const stop = onConversationListChange(heard);
  await renameConversation('one', 'Name');
  stop();
  await renameConversation('one', 'Another');
  expect(heard).toHaveBeenCalledTimes(1);
});

describe('conversationNames', () => {
  it('names every run of a conversation alike: the given name, else what it was first asked', async () => {
    const { conversationNames } = await import('../conversationList');
    const runs = [
      { sessionId: 'a', startedAt: 2, title: 'GAPS FILLING:' },
      { sessionId: 'a', startedAt: 1, title: 'Fix the seed' },
      { sessionId: 'b', startedAt: 3, title: 'Other' },
    ];
    expect(conversationNames(runs, {}).get('a')).toBe('Fix the seed');
    expect(conversationNames(runs, { a: 'fb-gaps' }).get('a')).toBe('fb-gaps');
    expect(conversationNames(runs, {}).get('b')).toBe('Other');
  });
});

it('archives a conversation apart from removing it, and unarchives it', async () => {
  const { archiveConversations, archivedIds, unarchiveConversations } = await import('../conversationList');
  await archiveConversations(['one'], 40);
  expect([...(await archivedIds())]).toEqual(['one']);
  // Archived is still listed: the list filters it, the store only keeps the mark.
  expect((await asListed([run('one'), run('two')])).map((item) => item.sessionId)).toEqual(['one', 'two']);
  await removeConversations(['two'], 50);
  expect([...(await archivedIds())]).toEqual(['one']);
  await unarchiveConversations(['one']);
  expect((await archivedIds()).size).toBe(0);
});

it('ends the wait of a removed conversation, so nothing wakes it, and leaves the others', async () => {
  const { loadWake, saveWake } = await import('../wakes/store');
  const wake = (sessionId: string) => ({ version: 1, sessionId, runId: `run-${sessionId}`, projectRoot: '/w/a', projectName: 'a', reason: 'the build', armedAt: 1, dueAt: Date.now() + 60_000, count: 0, quiet: 0 }) as never;
  await saveWake(wake('one'));
  await saveWake(wake('two'));
  await removeConversations(['one'], 50);
  expect(await loadWake('one')).toBeNull();
  expect(await loadWake('two')).not.toBeNull();
});
