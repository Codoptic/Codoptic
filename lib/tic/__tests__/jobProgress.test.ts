/** A job's progress in a chat: one message per job, edited in place as it goes, and ending in its result. */
import { describe, expect, it, vi } from 'vitest';
import { registerProgressPort, type ProgressPort } from '../jobProgress';
import { registerChannelSender } from '../channelReplies';
import { listJobs, startJob, waitForJobs } from '../jobs';
import { useStateDir } from './adversary-harness';

const TIC = 'tic_progress';
useStateDir();

/** A chat that can edit: it records every message it is sent and every edit. */
function editingChat(gapMs: number) {
  const messages: string[] = [];
  const edits: string[] = [];
  const port: ProgressPort = {
    gapMs,
    send: async (_target, text) => { messages.push(text); return String(messages.length); },
    edit: async (_target, _ref, text) => { edits.push(text); return true; },
  };
  registerProgressPort('telegram', TIC, port);
  registerChannelSender('telegram', TIC, async (_target, text) => void messages.push(text));
  return { messages, edits };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('one progress message per job', () => {
  it('a chat that can edit gets one message for the job, changed as it goes, and ends with the result', async () => {
    const chat = editingChat(0);
    await startJob(TIC, {
      name: 'Office leases',
      kind: 'research',
      channel: { channel: 'telegram', target: '42' },
      run: async (run) => {
        await run.progress('Reading sources for report rep_7.');
        await run.progress('Writing the report.');
        return { state: 'done', summary: 'Office leases is ready.' };
      },
    });
    await waitForJobs(TIC);
    // The progress message ends as one short line, and the result is a new message: an edit makes no notification.
    expect(chat.messages).toEqual(['Office leases: Starting. Say “stop Office leases” to stop it.', 'Office leases is ready.']);
    expect(chat.edits.at(-1)).toBe('Done: Office leases.');
    expect(chat.edits.some((text) => text.includes('Writing the report.'))).toBe(true);
  });

  it('edits are kept at the app’s gap, and the latest line still shows once the gap has passed', async () => {
    const chat = editingChat(120);
    await startJob(TIC, {
      name: 'Battery prices',
      kind: 'research',
      channel: { channel: 'telegram', target: '42' },
      run: async (run) => {
        for (const step of ['Step one.', 'Step two.', 'Step three.']) await run.progress(step);
        await sleep(200);
        return { state: 'done', summary: 'Battery prices is ready.' };
      },
    });
    await waitForJobs(TIC);
    // Three quick lines are not three edits in a row: the middle ones are dropped, but the latest one is shown.
    expect(chat.edits.filter((text) => text.includes('Step two.'))).toHaveLength(0);
    expect(chat.edits.some((text) => text.includes('Step three.'))).toBe(true);
    expect(chat.edits.at(-1)).toBe('Done: Battery prices.');
    expect(chat.messages.at(-1)).toBe('Battery prices is ready.');
  });

  it('a job that ends at once still changes its own message, even when the chat is slow to take it', async () => {
    const chat = editingChat(0);
    registerProgressPort('telegram', TIC, {
      gapMs: 0,
      send: async (_target, text) => { await sleep(60); chat.messages.push(text); return '1'; },
      edit: async (_target, _ref, text) => { chat.edits.push(text); return true; },
    });
    await startJob(TIC, { name: 'Quick one', kind: 'task', channel: { channel: 'telegram', target: '42' }, run: async () => ({ state: 'done', summary: 'Quick one is ready.' }) });
    await waitForJobs(TIC);
    expect(chat.edits.at(-1)).toBe('Done: Quick one.');
  });

  it('a chat that never answers does not hold the job back', async () => {
    editingChat(0);
    registerProgressPort('telegram', TIC, { gapMs: 0, send: () => new Promise(() => undefined), edit: async () => true });
    let ran = false;
    void startJob(TIC, { name: 'Stuck chat', kind: 'task', channel: { channel: 'telegram', target: '42' }, run: async () => { ran = true; return { state: 'done', summary: 'Stuck chat is ready.' }; } });
    await vi.waitFor(() => expect(ran).toBe(true), { timeout: 9_000, interval: 100 });
    // The job's own record is written after it ran: the test ends with it, so nothing writes into a folder that is gone.
    await vi.waitFor(async () => expect((await listJobs(TIC)).find((job) => job.name === 'Stuck chat')?.state).toBe('done'), { timeout: 9_000, interval: 50 });
  }, 12_000);
});
