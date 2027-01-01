import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { McpSession } from '@/lib/code-space/runtime/mcp/session';
import { CARD_MIME } from '../constants';

/** Kept card files belong to the run that kept them: they go with its conversation, or with its record when retention prunes it. */
let stateDir = '';
let store: typeof import('../store');
let owners: typeof import('../owners');
let server: typeof import('../server');

beforeEach(async () => {
  stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-apps-owners-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
  store = await import('../store');
  owners = await import('../owners');
  server = await import('../server');
  server.resetCardRegistryForTests();
});

afterEach(async () => {
  await fs.rm(stateDir, { recursive: true, force: true });
});

const result = (text: string) => ({ content: [{ type: 'text' as const, text }], isError: false });

describe('kept card files go with their conversation (owners.ts)', () => {
  it('ten cards kept at the same moment are all recorded, and all go with the conversation', async () => {
    const ids = await Promise.all(Array.from({ length: 10 }, async (_, i) => (await store.storeCardResult(result(`answer ${i}`))) as string));
    await Promise.all(ids.map((id) => owners.recordKeptCard('s1', 'r1', [{ kind: 'results', id }])));
    await owners.forgetKeptCards('s1');
    expect(await Promise.all(ids.map((id) => store.loadCardResult(id)))).toEqual(ids.map(() => null));
  });

  it('removing a conversation removes its page and answer, and a file another conversation keeps stays', async () => {
    const shared = (await store.storeCardHtml('<p>shared</p>')) as string;
    const only = (await store.storeCardResult(result('only in s1'))) as string;
    await owners.recordKeptCard('s1', 'r1', [{ kind: 'html', id: shared }, { kind: 'results', id: only }]);
    await owners.recordKeptCard('s2', 'r9', [{ kind: 'html', id: shared }]);

    await owners.forgetKeptCards('s1');
    expect(await store.loadCardResult(only)).toBeNull();
    expect(await store.loadCardHtml(shared)).not.toBeNull();

    await owners.forgetKeptCards('s2');
    expect(await store.loadCardHtml(shared)).toBeNull();
  });

  it('a pruned run lets go its own files only', async () => {
    const a = (await store.storeCardHtml('<p>run a</p>')) as string;
    const b = (await store.storeCardHtml('<p>run b</p>')) as string;
    await owners.recordKeptCard('s1', 'ra', [{ kind: 'html', id: a }]);
    await owners.recordKeptCard('s1', 'rb', [{ kind: 'html', id: b }]);
    const digest = owners.digestOf('ra');
    await owners.forgetKeptCards('s1', [digest]);
    expect(await store.loadCardHtml(a)).toBeNull();
    expect(await store.loadCardHtml(b)).not.toBeNull();
  });

  it('a card kept for a run with its owner is removed with that conversation', async () => {
    const session = {
      state: 'ready',
      readCardResource: async () => ({ html: '<p>kept by a run</p>', mimeType: CARD_MIME }),
    } as unknown as McpSession;
    const kept = await server.keepCardRun(session, 'k', 'ui://x/app', result('answer'), { autonomy: 'auto_safe_tools' } as never, { sessionId: 's7', runId: 'r7' } as never);
    expect(kept.htmlHash).toBeTruthy();
    expect(kept.resultId).toBeTruthy();
    expect(await store.loadCardResult(kept.resultId as string)).not.toBeNull();
    await owners.forgetKeptCards('s7');
    expect(await store.loadCardResult(kept.resultId as string)).toBeNull();
    expect(await store.loadCardHtml(kept.htmlHash as string)).toBeNull();
  });
});
