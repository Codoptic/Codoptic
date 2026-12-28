import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ root: '', live: new Set<string>(), records: [] as Array<Record<string, unknown> & { runId: string; sessionId: string; startedAt: number }>, restore: vi.fn(async () => ({ ok: true, restored: ['a.txt'], deleted: [], skipped: [] })) }));
vi.mock('@/lib/code-space/runtime/runIndex', async (original) => ({ ...(await original<object>()), readRunRecord: async (id: string) => m.records.find((run) => run.runId === id) ?? null, listRunRecords: async () => [...m.records].sort((a, b) => b.startedAt - a.startedAt) }));
vi.mock('@/lib/code-space/runtime/snapshots/runProject', () => ({ projectForRun: async () => ({ rootPath: m.root }) }));
vi.mock('@/lib/code-space/runtime/snapshots/shadowGit', () => ({ snapshotForRun: async () => ({ id: 'snap' }), restoreSnapshot: m.restore }));
vi.mock('../inbox', () => ({ isLive: (id: string) => m.live.has(id) }));
const start = vi.hoisted(() => vi.fn());
vi.mock('@/lib/code-space/runtime/agentRuntime', () => ({ AgentRuntime: class { run = start; } }));

const { saveContinuation, listAwayRuns, readContinuation } = await import('@/lib/code-space/runtime/sessionContinuation');
const { loadSessionThread, saveSessionThread, threadDigest } = await import('@/lib/code-space/runtime/sessionThreadStore');
const { takenBackRuns } = await import('@/lib/code-space/runtime/conversationList');
const { rewindConversation } = await import('@/lib/code-space/runtime/conversationRewind');
const { branchFrom, editMessage, forkConversation } = await import('../goBack');

const said = ['first', 'second', 'third'];
let session = '';
beforeEach(async () => {
  m.root = await mkdtemp(path.join(os.tmpdir(), 'back-'));
  await writeFile(path.join(m.root, 'a.txt'), 'x');
  session = `session:${Math.random()}`;
  m.live.clear();
  m.restore.mockClear();
  m.records = said.map((_, index) => ({ runId: `${session}-r${index + 1}`, sessionId: session, startedAt: index + 1 }));
  start.mockReset().mockImplementation(async (_request: unknown, emit: (event: unknown) => void) => emit({ type: 'structured_event', event: { type: 'run.created', runId: 'run:new' } }));
  const messages = said.flatMap((content) => [{ role: 'user' as const, content }, { role: 'assistant' as const, content: `${content} answered` }]);
  await saveSessionThread({ sessionId: session, root: m.root, messages, savedAt: Date.now(), turns: 3, userMessageCount: 3, turnMarks: said.map((content, index) => ({ ordinal: index + 1, index: index * 2, digest: threadDigest(content), runId: `${session}-r${index + 1}` })) });
  await saveContinuation(`${session}-r3`, { sessionId: session, projectName: 'p', projectRoot: m.root, mode: 'code', providerId: 'freerouter', messages: messages.slice(0, 5) } as never);
});
const asked = () => (start.mock.calls[0]![0] as { sessionId: string; messages: Array<{ content: string }> });

describe('going back from the phone', () => {
  it('puts the files back, takes the later messages out of what the agent and the phone know, and sends the new words', async () => {
    expect(await editMessage(`${session}-r2`, 'second, better')).toMatchObject({ ok: true, runId: 'run:new' });
    expect(m.restore).toHaveBeenCalledTimes(1);
    expect(asked().messages.map((message) => message.content)).toEqual(['first', 'first answered', 'second, better']);
    expect((await loadSessionThread(session, m.root))?.messages.map((message) => message.content)).toEqual(['first', 'first answered']);
    expect([...(await takenBackRuns())]).toEqual(expect.arrayContaining([`${session}-r2`, `${session}-r3`]));
    await vi.waitFor(async () => expect((await listAwayRuns()).at(-1)).toMatchObject({ fromRunId: `${session}-r3`, wentBackTo: `${session}-r2`, runId: 'run:new' }));
  });

  it('changes nothing while it works, or when the files cannot be put back', async () => {
    m.live.add(`${session}-r3`);
    expect(await editMessage(`${session}-r2`, 'x')).toMatchObject({ ok: false, code: 'busy' });
    m.live.clear();
    m.restore.mockResolvedValueOnce({ ok: false, reason: 'no room' } as never);
    expect(await editMessage(`${session}-r2`, 'x')).toMatchObject({ ok: false });
    expect((await readContinuation(session, `${session}-r3`))?.request.messages).toHaveLength(5);
    expect(start).not.toHaveBeenCalled();
  });

  it('goes back once when tapped twice', async () => {
    const both = await Promise.all([editMessage(`${session}-r2`, 'x'), editMessage(`${session}-r2`, 'x')]);
    expect(both.filter((result) => result.ok)).toHaveLength(1);
    expect(m.restore).toHaveBeenCalledTimes(1);
  });

  it('after going back on the Mac, a reply from the phone goes on from there too', async () => {
    expect(await rewindConversation({ sessionId: session, ordinal: 3, rootOf: async () => m.root })).toMatchObject({ ok: true });
    expect((await readContinuation(session, `${session}-r2`))?.request.messages.map((message) => message.content)).toEqual(['first', 'first answered', 'second', 'second answered']);
  });

  it('a branch knows what came before and leaves the first session alone', async () => {
    expect(await branchFrom(`${session}-r1`, 'try the other way')).toMatchObject({ ok: true, runId: 'run:new' });
    expect(asked().sessionId).not.toBe(session);
    expect(asked().messages.map((message) => message.content)).toEqual(['first', 'first answered', 'try the other way']);
    expect((await loadSessionThread(asked().sessionId, m.root))?.messages).toHaveLength(2);
    expect((await loadSessionThread(session, m.root))?.messages).toHaveLength(6);
    expect(m.restore).not.toHaveBeenCalled();
    expect(await readFile(path.join(m.root, 'a.txt'), 'utf8')).toBe('x');
  });

  it('a fork copies the whole conversation and does not start a run', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'fork-'));
    const saved = process.env.CODOPTIC_STATE_DIR;
    process.env.CODOPTIC_STATE_DIR = dir;
    const store = globalThis as typeof globalThis & { __codeSpaceEventStore?: unknown };
    delete store.__codeSpaceEventStore;
    m.records = said.map((_, index) => ({ runId: `${session}-r${index + 1}`, sessionId: session, startedAt: index + 1, projectRoot: m.root, projectName: 'p', title: 'first', mode: 'code', state: 'done', pid: 1, updatedAt: index + 1, tokens: 0, turns: 1, version: 1 }));
    const messages = said.flatMap((content) => [{ role: 'user' as const, content }, { role: 'assistant' as const, content: `${content} answered` }]);
    await saveSessionThread({ sessionId: session, root: m.root, messages, savedAt: Date.now(), turns: 3, userMessageCount: 3, turnMarks: said.map((content, index) => ({ ordinal: index + 1, index: index * 2, digest: threadDigest(content), runId: `${session}-r${index + 1}` })) });
    await saveContinuation(`${session}-r3`, { sessionId: session, projectName: 'p', projectRoot: m.root, mode: 'code', providerId: 'freerouter', messages: messages.slice(0, 5) } as never);
    try {
      const result = await forkConversation(`${session}-r3`);
      expect(result).toMatchObject({ ok: true });
      if (!result.ok) throw new Error(result.said);
      expect(result.runId).toBeTruthy();
      expect(result.runId).not.toBe(`${session}-r3`);
      expect(start).not.toHaveBeenCalled();
      expect((await loadSessionThread(session, m.root))?.messages).toHaveLength(6);
      const names = await (await import('@/lib/code-space/runtime/conversationList')).givenNames();
      const forked = Object.keys(names).find((id) => id !== session);
      expect(forked).toBeTruthy();
      expect(names[forked!]).toMatch(/^Fork of /);
      expect((await loadSessionThread(forked!, m.root))?.messages).toHaveLength(6);
    } finally {
      process.env.CODOPTIC_STATE_DIR = saved;
      delete store.__codeSpaceEventStore;
    }
  });
});
