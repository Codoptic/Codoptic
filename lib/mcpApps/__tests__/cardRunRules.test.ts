import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { McpSession } from '@/lib/code-space/runtime/mcp/session';
import type { AutonomyLevel } from '@/lib/code-space/domain';
import { CARD_MIME } from '../constants';

/** A server that is not an app on the Plugins page: the card's calls follow the run's access level, as the turn's do. */
let calls: string[] = [];
function fakeSession(): McpSession {
  return {
    state: 'ready',
    toolInfo: () => ({ appVisible: true, appOnly: false, readOnly: true }),
    callTool: async (tool: string) => {
      calls.push(tool);
      return { text: 'listed', isError: false, truncated: false, originalBytes: 6, result: { content: [{ type: 'text', text: 'listed' }], isError: false } };
    },
    readCardResource: async () => ({ html: '<p>card</p>', mimeType: CARD_MIME }),
  } as unknown as McpSession;
}

let stateDir = '';
let server: typeof import('../server');
let store: typeof import('../store');
const KEY = 'a'.repeat(32);

beforeEach(async () => {
  stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-apps-run-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
  calls = [];
  server = await import('../server');
  store = await import('../store');
  server.resetCardRegistryForTests();
  server.setCardChoiceForTests(async () => null);
});

afterEach(async () => {
  server.setCardChoiceForTests(null);
  server.resetCardRegistryForTests();
  delete process.env.CODOPTIC_STATE_DIR;
  await fs.rm(stateDir, { recursive: true, force: true });
});

async function runWith(autonomy: AutonomyLevel) {
  const session = fakeSession();
  server.registerCardServer(KEY, 'notes', session);
  const ref = await server.keepCardRun(session, KEY, 'ui://notes/view', { content: [{ type: 'text', text: 'listed' }], isError: false }, autonomy);
  return ref.resultId ?? '';
}

describe('a card call to a server that is not an app on the Plugins page asks as the turn asks (policy, turnRule.ts)', () => {
  it('in full access the read runs without an ask, as it does in the turn', async () => {
    const runId = await runWith('full_access_local');
    expect(await server.runCardCall({ key: KEY, tool: 'list', args: {}, runId })).toMatchObject({ ok: true });
    expect(calls).toEqual(['list']);
  });

  it('in an approval mode the call is asked, and runs only with its own ask', async () => {
    const runId = await runWith('approval_required');
    const asked = await server.runCardCall({ key: KEY, tool: 'list', args: {}, runId });
    expect(asked).toMatchObject({ ok: false, code: 'needs_confirmation' });
    expect(calls).toHaveLength(0);
    const askId = (asked as { askId?: string }).askId ?? '';
    expect(await server.runCardCall({ key: KEY, tool: 'list', args: {}, runId, askId })).toMatchObject({ ok: true });
  });

  it('in suggest-only the turn refuses the tool, and so does the card', async () => {
    const runId = await runWith('suggest_only');
    expect(await server.runCardCall({ key: KEY, tool: 'list', args: {}, runId })).toMatchObject({ ok: false, code: 'refused' });
    expect(calls).toHaveLength(0);
  });

  it('a call with no run it can be matched to asks (fails closed), even in full access', async () => {
    await runWith('full_access_local');
    expect(await server.runCardCall({ key: KEY, tool: 'list', args: {} })).toMatchObject({ ok: false, code: 'needs_confirmation' });
    expect(await server.runCardCall({ key: KEY, tool: 'list', args: {}, runId: 'b'.repeat(64) })).toMatchObject({ ok: false, code: 'needs_confirmation' });
    expect(calls).toHaveLength(0);
  });
});

describe('an answer over 4 MB is kept cut, with a note (store.ts)', () => {
  it('keeps the first parts that fit, says so in a note, and opens from the kept file', async () => {
    const part = { type: 'text', text: 'x'.repeat(1024 * 1024) };
    const result = { content: [part, part, part, part, part, part], isError: false, structuredContent: { big: true } };
    const id = await store.storeCardResult(result);
    expect(id).toMatch(/^[a-f0-9]{64}$/);
    const kept = (await store.loadCardResult(id ?? '')) as { content: unknown[]; note?: string; structuredContent?: unknown };
    expect(kept.note).toBe(store.CUT_NOTE);
    expect(kept.content.length).toBeGreaterThan(0);
    expect(kept.content.length).toBeLessThan(6);
    expect(kept.structuredContent).toBeUndefined();
    expect(JSON.stringify(kept).length).toBeLessThanOrEqual(store.MAX_KEPT_RESULT_BYTES);
  });

  it('an answer under the limit is kept whole, with no note', async () => {
    const result = { content: [{ type: 'text', text: 'short' }], isError: false, structuredContent: { ok: 1 } };
    const id = await store.storeCardResult(result);
    expect(await store.loadCardResult(id ?? '')).toEqual(result);
  });
});
