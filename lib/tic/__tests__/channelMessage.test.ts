/** Chat channels while Tic works: a stop word stops at once, any other message changes direction and its reply still reaches the channel. */
import { describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers/types';
import { ticView } from '../api';
import { busy, endTurn, startTurn, stepStart } from '../live';
import { visibleEntries } from '../conversations';
import { channelMessage, resumeQueue, say } from '../service';
import { registerChannelSender } from '../channelReplies';
import { startJob, waitForJobs } from '../jobs';
import { settleOpen, trackReply } from '../openMessages';
import { firstTic, readState, readThread, updateState } from '../store';
import { turn, useStateDir } from './adversary-harness';

type Run = (input: { messages: unknown[]; tools: { name: string }[]; signal?: AbortSignal }) => Promise<AssistantTurn>;
const hooks = vi.hoisted(() => ({ run: null as Run | null }));

vi.mock('../model', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../model')>();
  return {
    ...actual,
    cloudSession: () => ({ id: 'fake', model: 'fake', apiKey: '' }),
    localSession: async () => null,
    ticModel: () => async (messages: unknown[], tools: { name: string }[], _facts: unknown, signal?: AbortSignal) => {
      if (!hooks.run) throw new Error('no fake model set');
      return hooks.run({ messages, tools, signal });
    },
  };
});
vi.mock('../connectors/mcp', () => ({
  mcpTools: async () => [],
  serverCatalogue: async () => ({ built: [], failed: 0, remote: 0, waiting: 0, details: [] }),
  offerFrom: () => ({ tools: [], summary: [], details: [] }),
  appTools: async () => [],
}));
vi.mock('@/lib/remote/push', () => ({ pushToPhones: async () => 0 }));

useStateDir();

async function until(check: () => boolean | Promise<boolean>, ms = 10_000, label = 'wait'): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out waiting: ${label}`);
}

/** The first run waits until it is aborted; any later run answers with its own marker. */
function slowFirstRun(started: string[], signals: AbortSignal[]) {
  hooks.run = async ({ messages, signal }) => {
    const text = JSON.stringify(messages);
    const marker = text.includes('NOW-MSG') ? 'NOW-MSG' : 'FIRST-MSG';
    started.push(marker);
    if (marker !== 'FIRST-MSG') return turn(`Done with ${marker}.`);
    signals.push(signal!);
    return new Promise<AssistantTurn>((_, reject) => signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
  };
}

describe('channelMessage while Tic is working', () => {
  it('stops at once on a stop word, says what was done, and drops what was waiting', async () => {
    const tic = await firstTic();
    const started: string[] = [];
    const signals: AbortSignal[] = [];
    slowFirstRun(started, signals);
    await say(tic.id, 'FIRST-MSG wait', 'mac');
    await until(() => started.length === 1 && busy(tic.id), 10_000, 'first run started');
    await say(tic.id, 'LATER-MSG after', 'phone');
    const outcome = await channelMessage(tic.id, 'Stop.', 'telegram', {});
    expect(outcome.reply).toBeUndefined();
    expect(outcome.text).toMatch(/^Stopped\./);
    expect(outcome.text).toMatch(/1 waiting message was dropped/);
    expect(signals[0]?.aborted).toBe(true);
    await until(() => !busy(tic.id), 10_000, 'stopped run ended');
    expect((await readState(tic.id)).queue ?? []).toHaveLength(0);
    expect(started).toEqual(['FIRST-MSG']);
    expect((await ticView(tic.id)).recent[0]?.outcome).toBe('stopped');
  });

  it('stops on a stop word that replies to a picture, and adds no note', async () => {
    const tic = await firstTic();
    const started: string[] = [];
    slowFirstRun(started, []);
    await say(tic.id, 'FIRST-MSG wait', 'mac');
    await until(() => started.length === 1 && busy(tic.id), 10_000, 'first run started');
    const outcome = await channelMessage(tic.id, 'stop', 'telegram', {}, { about: "The person's next message replies to the file images/fox.png." });
    expect(outcome.text).toMatch(/^Stopped\./);
    await until(() => !busy(tic.id), 10_000, 'stopped run ended');
    expect((await readThread(tic.id)).some((entry) => entry.text.includes('fox.png'))).toBe(false);
  });

  it('tells the model what a reply is about, beside words kept exactly as typed', async () => {
    const tic = await firstTic();
    let seen = '';
    hooks.run = async ({ messages }) => { seen = JSON.stringify(messages); return turn('Darker now.'); };
    const outcome = await channelMessage(tic.id, 'make it darker', 'telegram', {}, { about: 'It replies to the file images/fox.png.' });
    expect((await outcome.reply)?.text).toBe('Darker now.');
    expect(seen).toContain('images/fox.png');
    const thread = await readThread(tic.id);
    expect(thread.find((entry) => entry.role === 'you')?.text).toBe('make it darker');
    expect(visibleEntries(thread).some((entry) => entry.text.includes('fox.png'))).toBe(false);
  });

  it('turns a message that replaces the work into a change of direction and gives the channel its reply', async () => {
    const tic = await firstTic();
    const started: string[] = [];
    const signals: AbortSignal[] = [];
    slowFirstRun(started, signals);
    await say(tic.id, 'FIRST-MSG wait', 'mac');
    await until(() => started.length === 1 && busy(tic.id), 10_000, 'first run started');
    const outcome = await channelMessage(tic.id, 'Actually, NOW-MSG switch to the invoice', 'telegram', {});
    expect(outcome.text).toBe('Got it, changing direction.');
    expect(signals[0]?.aborted).toBe(true);
    await expect(outcome.reply).resolves.toMatchObject({ role: 'tic', text: 'Done with NOW-MSG.' });
  });

  it('stops at once even when an earlier reply is still being sent over a slow network', async () => {
    const tic = await firstTic();
    const started: string[] = [];
    slowFirstRun(started, []);
    let release = () => {};
    trackReply(tic.id, new Promise<void>((resolve) => { release = resolve; }));
    await say(tic.id, 'FIRST-MSG wait', 'mac');
    await until(() => started.length === 1 && busy(tic.id), 10_000, 'first run started');
    const outcome = await Promise.race([channelMessage(tic.id, 'stop', 'telegram', {}), new Promise<null>((resolve) => { setTimeout(() => resolve(null), 3_000); })]);
    release();
    expect(outcome?.text).toMatch(/^Stopped\./);
    await until(() => !busy(tic.id), 10_000, 'stopped run ended');
    await settleOpen();
  });

  it('asks as normal when nothing is running, so a stop word is an ordinary message then', async () => {
    const tic = await firstTic();
    hooks.run = async () => turn('Quiet reply.');
    const reply = await channelMessage(tic.id, 'stop', 'telegram', {}, {}, async () => ({ id: 'e9', at: 9, role: 'tic', text: 'Asked.' }));
    await expect(reply.reply).resolves.toMatchObject({ text: 'Asked.' });
    expect(reply.text).toBeUndefined();
  });
});

describe('messages that arrive together', () => {
  it('adds a message sent mid-turn to what Tic is doing, and the model reads it at its next step', async () => {
    const tic = await firstTic();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const seen: string[] = [];
    let calls = 0;
    hooks.run = async ({ messages }) => {
      calls += 1;
      seen.push(JSON.stringify(messages));
      if (calls === 1) { await gate; return turn('First look done.'); }
      return turn('Checked both, ADD-MSG included.');
    };
    await say(tic.id, 'FIRST-MSG check my calendar', 'mac');
    await until(() => calls === 1 && busy(tic.id), 10_000, 'first step started');
    const added = await channelMessage(tic.id, 'ADD-MSG for Friday', 'telegram', {});
    expect(added.text).toBe('Noted. I will take it in with what I am doing.');
    expect(added.reply).toBeUndefined();
    release();
    await until(() => calls === 2 && !busy(tic.id), 10_000, 'second step ran');
    expect(seen[1]).toContain('ADD-MSG for Friday');
    expect((await readState(tic.id)).queue ?? []).toHaveLength(0);
  });

  it('replaces the work only when the message says so', async () => {
    const tic = await firstTic();
    const started: string[] = [];
    const signals: AbortSignal[] = [];
    slowFirstRun(started, signals);
    await say(tic.id, 'FIRST-MSG wait', 'mac');
    await until(() => started.length === 1 && busy(tic.id), 10_000, 'first run started');
    const outcome = await channelMessage(tic.id, 'Actually, NOW-MSG do the invoice instead', 'telegram', {});
    expect(outcome.text).toBe('Got it, changing direction.');
    expect(signals[0]?.aborted).toBe(true);
    await expect(outcome.reply).resolves.toMatchObject({ text: 'Done with NOW-MSG.' });
  });

  it('answers two messages sent within two seconds, before Tic has done anything, with one reply and no change of direction', async () => {
    const tic = await firstTic();
    const started: string[] = [];
    const signals: AbortSignal[] = [];
    slowFirstRun(started, signals);
    const first = channelMessage(tic.id, 'FIRST-MSG hi', 'telegram', {});
    await until(() => started.length === 1 && busy(tic.id), 10_000, 'first run started');
    const second = await channelMessage(tic.id, 'NOW-MSG can you check my calendar', 'telegram', {});
    expect(second.text).toBeUndefined();
    await expect(first).resolves.toEqual({ reply: expect.any(Promise) });
    await expect(second.reply).resolves.toMatchObject({ text: 'Done with NOW-MSG.' });
    const first2 = await first;
    await expect(first2.reply).resolves.toBeNull();
    const thread = await readThread(tic.id);
    expect(thread.some((entry) => entry.text.startsWith('Changed direction.'))).toBe(false);
  });
});

describe('a queued message after a restart', () => {
  it('still sends its reply to the chat it came from, though nothing is waiting for it in memory', async () => {
    const tic = await firstTic();
    hooks.run = async () => turn('Done after restart.');
    const sent: Array<{ target: string; text: string }> = [];
    registerChannelSender('telegram', tic.id, async (target, text) => void sent.push({ target, text }));
    await updateState(tic.id, (state) => {
      state.queue = [{ id: 'q_restart', text: 'Book the table', at: Date.now(), via: 'telegram', replyTo: { channel: 'telegram', target: '4242' } }];
    });
    await resumeQueue(tic.id);
    await until(() => sent.length === 1, 10_000, 'reply sent to the channel');
    expect(sent[0]).toEqual({ target: '4242', text: 'Done after restart.' });
  });
});

describe('what a stop says', () => {
  it('says plainly that nothing was finished when no step had run', async () => {
    const tic = await firstTic();
    const running = startTurn(tic.id, 'telegram');
    try {
      const outcome = await channelMessage(tic.id, 'cancel', 'telegram', {});
      expect(outcome.text).toBe("Stopped. I hadn't finished anything yet.");
    } finally {
      endTurn(tic.id, running, 'stopped');
    }
  });

  it('names the step that was running when the stop came', async () => {
    const tic = await firstTic();
    const running = startTurn(tic.id, 'telegram');
    try {
      stepStart(tic.id, 's1', 'browser_open');
      const outcome = await channelMessage(tic.id, 'stop', 'telegram', {});
      expect(outcome.text).toBe("Stopped. I was in the middle of browser open, and hadn't finished anything yet.");
      expect(outcome.text).not.toMatch(/No actions were logged/);
    } finally {
      endTurn(tic.id, running, 'stopped');
    }
  });
});

describe('asking about jobs from a chat', () => {
  it('answers what is running, and the turn keeps going', async () => {
    const tic = await firstTic();
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => { finish = resolve; });
    await startJob(tic.id, { name: 'EV battery recycling', kind: 'research', run: async () => { await gate; return { state: 'done', summary: 'Done.' }; } });
    const running = startTurn(tic.id, 'telegram');
    try {
      const outcome = await channelMessage(tic.id, 'What are you working on?', 'telegram', {});
      expect(outcome.text).toContain('- EV battery recycling: Starting.');
      expect(busy(tic.id)).toBe(true);
      expect(outcome.reply).toBeUndefined();
    } finally {
      finish();
      await waitForJobs(tic.id);
      endTurn(tic.id, running, 'stopped');
    }
  });
});

describe('a server question waiting in a chat', () => {
  it('takes the next chat reply as the answer, and does not start a model run', async () => {
    const tic = await firstTic();
    const { askInChat } = await import('../serverQuestions');
    const sent: string[] = [];
    const pending = askInChat(
      { ticId: tic.id, channel: 'telegram', server: 'maps', message: 'Which size?', fields: [{ name: 'size', title: 'Size', kind: 'choice', required: false, options: ['small', 'large'] }] },
      async (text) => (sent.push(text), true),
    );
    const before = hooks.run;
    const outcome = await channelMessage(tic.id, '2', 'telegram', {});
    expect(outcome.text).toBe('Sent your answer to maps.');
    expect(hooks.run).toBe(before);
    expect(await pending).toEqual({ action: 'accept', content: { size: 'large' } });
    expect(sent[0]).toContain('1. small\n2. large');
  });
});
