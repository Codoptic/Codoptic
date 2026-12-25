import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChatMessage } from '@/lib/agent/providers';
import { recordTurnMark } from '../run/codeMode';
import type { CodeAgentLoop } from '../codeAgentLoop';
import { forkSessionThread, loadSessionThread, saveSessionThread, threadDigest, type TurnMark } from '../sessionThreadStore';

let dir = '';
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'session-fork-'));
  process.env.CODE_SPACE_SESSION_THREAD_DIR = dir;
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const prompt = (text: string): ChatMessage => ({ role: 'user', content: text });
const reply = (text: string): ChatMessage => ({ role: 'assistant', content: text });

/** Three turns: "first" (ordinal 1), "second" (2) with a tool result, "third" (3). */
function threeTurns(): { messages: ChatMessage[]; turnMarks: TurnMark[] } {
  const messages: ChatMessage[] = [
    { role: 'system', content: 'sys' },
    prompt('first prompt'),
    reply('first answer'),
    prompt('second prompt'),
    { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'read_file', input: { path: 'a.ts' } }] },
    { role: 'tool', content: '', toolResults: [{ toolCallId: 'c1', content: 'file body' }] },
    reply('second answer'),
    prompt('third prompt'),
    reply('third answer'),
  ];
  const turnMarks: TurnMark[] = [
    { ordinal: 1, index: 1, digest: threadDigest('first prompt') },
    { ordinal: 2, index: 3, digest: threadDigest('second prompt') },
    { ordinal: 3, index: 7, digest: threadDigest('third prompt') },
  ];
  return { messages, turnMarks };
}

async function saveOriginal(sessionId = 'orig') {
  const { messages, turnMarks } = threeTurns();
  await saveSessionThread({ sessionId, root: '/proj', messages, savedAt: Date.now(), turns: 3, userMessageCount: 3, turnMarks });
  return messages;
}

describe('forkSessionThread', () => {
  it('keeps the conversation up to a user message and none of the later turns', async () => {
    await saveOriginal();
    const result = await forkSessionThread({ sourceSessionId: 'orig', targetSessionId: 'fork', ordinal: 2, includeReply: false });
    expect(result).toEqual({ carried: true });
    const fork = await loadSessionThread('fork', '/proj', 3);
    expect(fork?.messages.map((m) => m.content)).toEqual(['sys', 'first prompt', 'first answer', 'second prompt']);
    expect(fork?.userMessageCount).toBe(2);
    expect(fork?.turnMarks?.map((mark) => mark.ordinal)).toEqual([1, 2]);
  });

  it('keeps the whole turn, answer and its tool results, when the branch starts from the reply', async () => {
    await saveOriginal();
    const result = await forkSessionThread({ sourceSessionId: 'orig', targetSessionId: 'fork', ordinal: 2, includeReply: true });
    expect(result.carried).toBe(true);
    const fork = await loadSessionThread('fork', '/proj', 3);
    expect(fork?.messages.at(-1)?.content).toBe('second answer');
    expect(fork?.messages.flatMap((m) => m.toolResults ?? []).map((r) => r.content)).toEqual(['file body']);
    expect(fork?.messages.some((m) => m.content === 'third prompt')).toBe(false);
  });

  it('keeps the latest turn whole when it is the one being branched from', async () => {
    await saveOriginal();
    await forkSessionThread({ sourceSessionId: 'orig', targetSessionId: 'fork', ordinal: 3, includeReply: true });
    const fork = await loadSessionThread('fork', '/proj', 4);
    expect(fork?.messages.at(-1)?.content).toBe('third answer');
  });

  it('leaves the original thread exactly as it was', async () => {
    await saveOriginal();
    const saved = readFileSync(path.join(dir, 'orig.json'), 'utf8');
    await forkSessionThread({ sourceSessionId: 'orig', targetSessionId: 'fork', ordinal: 1, includeReply: false });
    expect(readFileSync(path.join(dir, 'orig.json'), 'utf8')).toBe(saved);
    expect((await loadSessionThread('orig', '/proj', 4))?.messages).toHaveLength(9);
  });

  it('refuses, and writes nothing, when the original has no saved memory', async () => {
    const result = await forkSessionThread({ sourceSessionId: 'missing', targetSessionId: 'fork', ordinal: 1, includeReply: false });
    expect(result.carried).toBe(false);
    expect(result.reason).toMatch(/no saved memory/);
    expect(await loadSessionThread('fork', '/proj')).toBeNull();
  });

  it('refuses when the saved turn no longer matches the message (compaction or a rewind changed it)', async () => {
    const { messages, turnMarks } = threeTurns();
    messages[3] = prompt('something else entirely');
    await saveSessionThread({ sessionId: 'orig', root: '/proj', messages, savedAt: Date.now(), turns: 3, turnMarks });
    const result = await forkSessionThread({ sourceSessionId: 'orig', targetSessionId: 'fork', ordinal: 2, includeReply: false });
    expect(result.carried).toBe(false);
    expect(result.reason).toMatch(/no longer lines up/);
  });

  it('refuses a branch from a reply whose answer was not saved yet', async () => {
    const { messages, turnMarks } = threeTurns();
    const cut = messages.slice(0, 4);
    await saveSessionThread({ sessionId: 'orig', root: '/proj', messages: cut, savedAt: Date.now(), turns: 2, turnMarks: turnMarks.slice(0, 2) });
    const result = await forkSessionThread({ sourceSessionId: 'orig', targetSessionId: 'fork', ordinal: 2, includeReply: true });
    expect(result.carried).toBe(false);
    expect(result.reason).toMatch(/not saved yet/);
  });

  it('refuses an unknown turn', async () => {
    await saveOriginal();
    const result = await forkSessionThread({ sourceSessionId: 'orig', targetSessionId: 'fork', ordinal: 9, includeReply: false });
    expect(result.carried).toBe(false);
  });
});

describe('recordTurnMark', () => {
  function fakeLoop(messages: ChatMessage[]): CodeAgentLoop {
    return { exportThread: () => messages.map((m) => ({ ...m })) } as unknown as CodeAgentLoop;
  }

  it('marks the user message that was just appended, with its ordinal and a digest of its start', () => {
    const holder: { turnMarks?: TurnMark[] } = {};
    recordTurnMark(holder as never, fakeLoop([{ role: 'system', content: 's' }, prompt('hello there')]), false, 1);
    expect(holder.turnMarks).toEqual([{ ordinal: 1, index: 1, digest: threadDigest('hello there') }]);
  });

  it('does not mark a turn that is not the person\'s own message (a restarted goal) and does not mark a non-user message', () => {
    const holder: { turnMarks?: TurnMark[] } = {};
    recordTurnMark(holder as never, fakeLoop([{ role: 'system', content: 's' }, prompt('brief')]), true, 1);
    expect(holder.turnMarks).toBeUndefined();
    recordTurnMark(holder as never, fakeLoop([{ role: 'system', content: 's' }, reply('answer')]), false, 2);
    expect(holder.turnMarks).toBeUndefined();
  });

  it('replaces a mark for the same ordinal rather than stacking it', () => {
    const holder: { turnMarks?: TurnMark[] } = { turnMarks: [{ ordinal: 1, index: 1, digest: 'old' }] };
    recordTurnMark(holder as never, fakeLoop([{ role: 'system', content: 's' }, prompt('again')]), false, 1);
    expect(holder.turnMarks).toEqual([{ ordinal: 1, index: 1, digest: threadDigest('again') }]);
  });
});

