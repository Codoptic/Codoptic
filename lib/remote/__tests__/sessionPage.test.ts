import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { archiveConversations, unarchiveConversations } from '@/lib/code-space/runtime/conversationList';
import { sessionPage } from '../inbox';

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'session-page-'));
  vi.stubEnv('CODOPTIC_STATE_DIR', dir);
  vi.stubEnv('CODE_SPACE_EVENT_STORE_DIR', path.join(dir, 'events'));
  await fs.mkdir(path.join(dir, '_runs'), { recursive: true });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(dir, { recursive: true, force: true });
});
const write = (runId: string, sessionId: string, startedAt: number, request: string) =>
  fs.writeFile(path.join(dir, '_runs', `${runId}.json`), JSON.stringify({ version: 1, runId, sessionId, projectRoot: '/w/a', projectName: 'a', title: request.slice(0, 40), request, mode: 'code', state: 'done', startedAt, updatedAt: startedAt + 5, tokens: 0, turns: 1, pid: 1 }));

it('pages through every conversation, however many, and finds one by a word from its first ask', async () => {
  // 120 conversations; the one asked about is the oldest, so it sits on the last page.
  for (let index = 0; index < 120; index += 1) await write(`r${index}`, `s${index}`, 1_000 + index, index === 0 ? 'Check the marmalade pipeline' : `Task ${index}`);
  const seen: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await sessionPage({ cursor });
    seen.push(...page.sessions.map((session) => session.sessionId));
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  expect(new Set(seen).size).toBe(120);
  const found = await sessionPage({ query: 'MARMALADE' });
  expect(found.sessions.map((session) => session.sessionId)).toEqual(['s0']);
  expect(found.nextCursor).toBeNull();
});

it('keeps archived sessions out of the list until the Archived view asks for them', async () => {
  await write('a1', 'kept', 2_000, 'Keep this one');
  await write('a2', 'put-away', 1_000, 'Put this away');
  await archiveConversations(['put-away']);
  expect((await sessionPage()).sessions.map((session) => session.sessionId)).toEqual(['kept']);
  expect((await sessionPage({ archived: true })).sessions.map((session) => session.sessionId)).toEqual(['put-away']);
  await unarchiveConversations(['put-away']);
  expect((await sessionPage()).sessions).toHaveLength(2);
});
