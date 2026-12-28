import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChatMessage } from '@/lib/agent/providers';
import { clearSessionThread, loadSessionThread, moveSessionThread, saveSessionThread } from '../sessionThreadStore';

let dir = '';
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'session-threads-'));
  process.env.CODE_SPACE_SESSION_THREAD_DIR = dir;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function thread(): ChatMessage[] {
  const messages: ChatMessage[] = [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'fix the bug' },
  ];
  for (let i = 0; i < 10; i += 1) {
    messages.push({ role: 'assistant', content: '', toolCalls: [{ id: `c${i}`, name: 'read_file', input: { path: `f${i}.ts` } }] });
    messages.push({ role: 'tool', content: '', toolResults: [{ toolCallId: `c${i}`, content: `${'x'.repeat(400)} result ${i}` }] });
  }
  return messages;
}

describe('sessionThreadStore', () => {
  it('round-trips a thread whole, so files read before a pause are still there', async () => {
    const pendingChanges = [{ path: 'src/a.ts', beforeContent: 'old', existedBefore: true }];
    await saveSessionThread({ sessionId: 's/1', root: '/proj', messages: thread(), savedAt: Date.now(), turns: 1, pendingChanges });
    const loaded = await loadSessionThread('s/1', '/proj');
    expect(loaded?.turns).toBe(1);
    const results = loaded!.messages.flatMap((m) => m.toolResults ?? []);
    expect(results[0]!.content).not.toMatch(/prior tool result wiped/);
    expect(results.at(-1)!.content).toMatch(/result 9$/);
    expect(loaded?.pendingChanges).toEqual(pendingChanges);
  });

  it('keeps the worktree a paused conversation was in, so the next message can re-enter it', async () => {
    await saveSessionThread({ sessionId: 's-wt', root: '/proj', messages: thread(), savedAt: Date.now(), turns: 1, worktreeId: 'agent-enter' });
    expect((await loadSessionThread('s-wt', '/proj'))?.worktreeId).toBe('agent-enter');
  });

  it('keeps the folders added with /add-dir', async () => {
    await saveSessionThread({ sessionId: 's-dir', root: '/proj', messages: thread(), savedAt: Date.now(), turns: 1, extraDirs: ['/other'] });
    expect((await loadSessionThread('s-dir', '/proj'))?.extraDirs).toEqual(['/other']);
  });

  it('drops the worktree when the conversation moves to another project', async () => {
    await saveSessionThread({ sessionId: 's-move', root: '/proj', messages: thread(), savedAt: Date.now(), turns: 1, worktreeId: 'agent-enter' });
    await moveSessionThread('s-move', '/other');
    const moved = await loadSessionThread('s-move', '/other');
    expect(moved?.root).toBe('/other');
    expect(moved?.worktreeId).toBeUndefined();
  });

  it('shortens old tool output only when the thread is too large to keep whole', async () => {
    const big = thread().map((m) => (m.toolResults ? { ...m, toolResults: m.toolResults.map((r) => ({ ...r, content: `${'z'.repeat(800_000)} ${r.content}` })) } : m));
    await saveSessionThread({ sessionId: 's6', root: '/proj', messages: big, savedAt: Date.now(), turns: 1 });
    const results = (await loadSessionThread('s6', '/proj'))!.messages.flatMap((m) => m.toolResults ?? []);
    expect(results[0]!.content).toMatch(/prior tool result wiped/);
    expect(results.at(-1)!.content).toMatch(/result 9$/);
  });

  it('ignores a thread saved for another project, and expired threads', async () => {
    await saveSessionThread({ sessionId: 's2', root: '/a', messages: thread(), savedAt: Date.now(), turns: 1 });
    expect(await loadSessionThread('s2', '/b')).toBeNull();
    await saveSessionThread({ sessionId: 's3', root: '/a', messages: thread(), savedAt: Date.now() - 101 * 24 * 3600_000, turns: 1 });
    expect(await loadSessionThread('s3', '/a')).toBeNull();
  });

  // QA pass 9: a goal restarted after a crash sends only its original brief, which read as a rewind.
  it('restores a thread when the caller has no conversation to compare, as a restarted goal does not', async () => {
    await saveSessionThread({ sessionId: 's5r', root: '/a', messages: thread(), savedAt: Date.now(), turns: 2, userMessageCount: 3 });
    expect(await loadSessionThread('s5r', '/a', undefined)).not.toBeNull();
  });

  it('drops a thread when the client conversation was rewound past it', async () => {
    await saveSessionThread({ sessionId: 's5', root: '/a', messages: thread(), savedAt: Date.now(), turns: 2, userMessageCount: 3 });
    expect(await loadSessionThread('s5', '/a', 4)).not.toBeNull();
    expect(await loadSessionThread('s5', '/a', 3)).toBeNull();
    expect(await loadSessionThread('s5', '/a', 4)).toBeNull();
  });

  it('clears a thread', async () => {
    await saveSessionThread({ sessionId: 's4', root: '/a', messages: thread(), savedAt: Date.now(), turns: 2 });
    await clearSessionThread('s4');
    expect(await loadSessionThread('s4', '/a')).toBeNull();
  });
});
