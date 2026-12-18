import { describe, expect, it, vi } from 'vitest';
import { performEditPromptRewind } from '../workspace/editPromptRewind';
import { createSession } from '../workspace/helpers';

function sessionWithRun() {
  const session = createSession('p1');
  session.messages = [
    { id: 'u1', role: 'user', content: 'first', createdAt: 1, metadata: { runId: 'run-1' } } as never,
    { id: 'a1', role: 'assistant', content: 'done', createdAt: 2 },
    { id: 'u2', role: 'user', content: 'second', createdAt: 3, metadata: { runId: 'run-2' } } as never,
  ];
  session.status = 'verified';
  session.filesChanged = ['a.ts'] as never;
  return session;
}

describe('performEditPromptRewind', () => {
  it('does NOT truncate and surfaces an error when the checkpoint restore fails', async () => {
    const session = sessionWithRun();
    const result = await performEditPromptRewind({
      session,
      messageId: 'u2',
      restoreCheckpoint: vi.fn().mockResolvedValue({ ok: false, error: 'HTTP 500' }),
      getLatest: () => session,
    });
    expect(result.status).toBe('failed');
    expect(result.status === 'failed' && result.error).toContain('chat was left unchanged');
    expect(result.status === 'failed' && result.error).toContain('HTTP 500');
  });

  it('rewinds the chat and clears run state once the restore succeeded', async () => {
    const session = sessionWithRun();
    const restore = vi.fn().mockResolvedValue({ ok: true });
    const result = await performEditPromptRewind({ session, messageId: 'u2', restoreCheckpoint: restore, getLatest: () => session, now: 99 });
    expect(restore).toHaveBeenCalledWith('run-2');
    expect(result.status).toBe('rewound');
    if (result.status !== 'rewound') return;
    expect(result.draft).toBe('second');
    expect(result.session.messages.map((m) => m.id)).toEqual(['u1', 'a1']);
    expect(result.session.status).toBe('idle');
    expect(result.session.filesChanged).toEqual([]);
    expect(result.session.updatedAt).toBe(99);
  });

  it('skips the restore for a prompt without a run, and ignores assistant messages', async () => {
    const session = sessionWithRun();
    session.messages[2] = { id: 'u3', role: 'user', content: 'no run', createdAt: 4 };
    const restore = vi.fn();
    const ok = await performEditPromptRewind({ session, messageId: 'u3', restoreCheckpoint: restore, getLatest: () => session });
    expect(restore).not.toHaveBeenCalled();
    expect(ok.status).toBe('rewound');
    const skipped = await performEditPromptRewind({ session, messageId: 'a1', restoreCheckpoint: restore, getLatest: () => session });
    expect(skipped.status).toBe('skipped');
  });

  it('skips when the message vanished while the restore ran', async () => {
    const session = sessionWithRun();
    const moved = { ...session, messages: session.messages.slice(0, 1) };
    const result = await performEditPromptRewind({
      session,
      messageId: 'u2',
      restoreCheckpoint: vi.fn().mockResolvedValue({ ok: true }),
      getLatest: () => moved,
    });
    expect(result.status).toBe('skipped');
  });
});
