/** One turn at a time per Tic: queueing, pause, stop notes, channels waiting their turn, choices and the live feed. */
import { describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers/types';
import { performTicAction, ticConversation, ticView } from '../api';
import { busy } from '../live';
import { ask, changeSettings, recoverHands, say, stop, ticView as viewOf } from '../service';
import { appendEntry, firstTic, readState, readThread, updateState } from '../store';
import { ticStreamResponse } from '../stream';
import { redactSecretsDeep } from '@/lib/security/secrets';
import { call, turn, useStateDir } from './adversary-harness';

/** The model is replaced by a hook each test sets; the real one would reach a provider. */
type Run = (input: { messages: unknown[]; tools: { name: string }[]; signal?: AbortSignal; onDelta?: (text: string) => void }) => Promise<AssistantTurn>;
const hooks = vi.hoisted(() => ({ run: null as Run | null }));

vi.mock('../model', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../model')>();
  return {
    ...actual,
    cloudSession: () => ({ id: 'fake', model: 'fake', apiKey: '' }),
    localSession: async () => null,
    ticModel: ({ onDelta }: { onDelta?: (text: string) => void }) => async (messages: unknown[], tools: { name: string }[], _facts: unknown, signal?: AbortSignal) => {
      if (!hooks.run) throw new Error('no fake model set');
      return hooks.run({ messages, tools, signal, onDelta });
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

const gate = () => {
  let open!: () => void;
  let opened = false;
  const wait = new Promise<void>((resolve) => { open = () => { opened = true; resolve(); }; });
  return { wait, open, isOpen: () => opened };
};

async function until(check: () => boolean | Promise<boolean>, ms = 10_000, label = 'wait'): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out waiting: ${label}`);
}

/** Holds the model until released, and reports when it has started. */
function holdModel(text = 'Done.') {
  const release = gate();
  const started = gate();
  hooks.run = async ({ signal }) => {
    started.open();
    await release.wait;
    if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
    return turn(text);
  };
  return { release, started };
}

describe('one turn at a time', () => {
  it('queues a message sent while busy, and runs it after the turn ends, in order', async () => {
    const tic = await firstTic();
    const { release, started } = holdModel('Reply to the first.');
    expect(await say(tic.id, 'first', 'mac')).toEqual({ queued: false });
    await until(() => started.isOpen() && busy(tic.id));
    expect(await say(tic.id, 'second', 'phone')).toEqual({ queued: true });
    expect((await viewOf(tic.id)).queued.map((item) => item.text)).toEqual(['second']);
    hooks.run = async () => turn('Reply to the second.');
    release.open();
    await until(async () => !busy(tic.id) && (await readState(tic.id)).queue?.length === 0 && (await readThread(tic.id)).some((entry) => entry.text === 'Reply to the second.'));
    const yous = (await readThread(tic.id)).filter((entry) => entry.role === 'you').map((entry) => [entry.text, entry.via]);
    expect(yous).toEqual([['first', 'mac'], ['second', 'phone']]);
  });

  it('keeps at most five waiting messages and says so when full', async () => {
    const tic = await firstTic();
    const { release, started } = holdModel();
    await say(tic.id, 'running', 'mac');
    await until(() => started.isOpen() && busy(tic.id));
    for (let index = 1; index <= 5; index += 1) expect(await say(tic.id, `wait ${index}`, 'phone')).toEqual({ queued: true });
    await expect(say(tic.id, 'one too many', 'phone')).rejects.toThrow('Tic already has 5 messages waiting');
    release.open();
    await until(async () => !busy(tic.id) && (await readState(tic.id)).queue?.length === 0);
  });

  it('lets a person take a waiting message back out', async () => {
    const tic = await firstTic();
    const { release, started } = holdModel();
    await say(tic.id, 'running', 'mac');
    await until(() => started.isOpen() && busy(tic.id));
    await say(tic.id, 'never mind', 'phone');
    const [waiting] = (await viewOf(tic.id)).queued;
    expect(await performTicAction({ do: 'unqueue', tic: tic.id, id: waiting!.id }, 'phone')).toEqual({ ok: true });
    expect((await viewOf(tic.id)).queued).toEqual([]);
    release.open();
    await until(() => !busy(tic.id));
  });

  it('holds waiting messages while paused, and runs them once unpaused', async () => {
    const tic = await firstTic();
    const { release, started } = holdModel();
    await say(tic.id, 'running', 'mac');
    await until(() => started.isOpen() && busy(tic.id));
    await say(tic.id, 'later', 'phone');
    await changeSettings(tic.id, { paused: true });
    hooks.run = async () => turn('Ran after the pause.');
    release.open();
    await until(() => !busy(tic.id));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect((await readState(tic.id)).queue?.map((item) => item.text)).toEqual(['later']);
    await changeSettings(tic.id, { paused: false });
    await until(async () => (await readThread(tic.id)).some((entry) => entry.text === 'Ran after the pause.'));
    expect((await readState(tic.id)).queue).toEqual([]);
  });

  it('makes a channel wait for the turn in progress and still get its reply', async () => {
    const tic = await firstTic();
    const { release, started } = holdModel('Busy reply.');
    await say(tic.id, 'running', 'mac');
    await until(() => started.isOpen() && busy(tic.id));
    let answered = false;
    hooks.run = async () => turn('The channel reply.');
    const reply = ask(tic.id, 'from telegram', 'telegram').then((entry) => { answered = true; return entry; });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(busy(tic.id)).toBe(true);
    expect(answered).toBe(false);
    release.open();
    const entry = await reply;
    expect(entry?.text).toBe('The channel reply.');
  });

  it('leaves a note on stop saying what was already done, or that nothing was', async () => {
    const tic = await firstTic();
    const release = gate();
    let step = 0;
    hooks.run = async ({ signal }) => {
      step += 1;
      if (step === 1) return turn('Saving that.', [call('r1', 'remember', { text: 'likes tea' })]);
      await new Promise<void>((_, reject) => {
        if (signal?.aborted) reject(new DOMException('aborted', 'AbortError'));
        signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      });
      return turn('never');
    };
    await say(tic.id, 'remember I like tea, then wait', 'mac');
    await until(async () => (await readThread(tic.id)).some((entry) => entry.toolName === 'remember'), 10_000, 'remember tool');
    stop(tic.id);
    await until(() => !busy(tic.id), 10_000, 'stop first');
    const notes = (await readThread(tic.id)).filter((entry) => entry.role === 'note').map((entry) => entry.text);
    expect(notes.at(-1)).toBe('Stopped. Already done in this turn: remember.');
    void release;

    hooks.run = async ({ signal }) => new Promise<AssistantTurn>((_, reject) => {
      if (signal?.aborted) reject(new DOMException('aborted', 'AbortError'));
      signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    });
    await say(tic.id, 'nothing yet', 'mac');
    await until(() => busy(tic.id), 10_000, 'busy second');
    stop(tic.id);
    await until(() => !busy(tic.id), 10_000, 'stop second');
    expect((await readThread(tic.id)).filter((entry) => entry.role === 'note').at(-1)?.text).toBe('Stopped. Nothing had been changed in this turn.');
  });
});

describe('choices', () => {
  it('attaches offered choices to the written question and ends the reply there', async () => {
    const tic = await firstTic();
    let step = 0;
    hooks.run = async () => {
      step += 1;
      if (step === 1) return turn('Which one?', [call('c1', 'offer_choices', { options: ['Tea', 'Coffee', 'Tea'], multi: false })]);
      return turn('Tea it is.');
    };
    await say(tic.id, 'pick a drink', 'mac');
    await until(() => !busy(tic.id));
    const entries = await readThread(tic.id);
    const reply = entries.find((entry) => entry.text === 'Which one?');
    expect(reply?.choices).toEqual({ options: ['Tea', 'Coffee'], multi: false });
    expect(step).toBe(1);
  });

  it('refuses a single choice without stopping the reply', async () => {
    const tic = await firstTic();
    let step = 0;
    hooks.run = async () => {
      step += 1;
      if (step === 1) return turn('Pick?', [call('c2', 'offer_choices', { options: ['Only one'] })]);
      return turn('Carrying on.');
    };
    await say(tic.id, 'pick', 'mac');
    await until(() => !busy(tic.id));
    const entries = await readThread(tic.id);
    expect(entries.some((entry) => entry.role === 'tool' && entry.failed)).toBe(true);
    expect(entries.find((entry) => entry.text === 'Pick?')?.choices).toBeUndefined();
    expect(entries.at(-1)?.text).toBe('Carrying on.');
  });
});

describe('conversations', () => {
  it('lists earlier conversations by their first words and reads one on its own', async () => {
    const tic = await firstTic();
    const first = await appendEntry(tic.id, { role: 'you', text: 'Plan my trip to Perth in March, with a budget of two thousand dollars and a list of places to see' });
    await appendEntry(tic.id, { role: 'tic', text: 'Here is a start.' });
    await appendEntry(tic.id, { role: 'note', text: 'Started a new conversation.', fresh: true });
    await appendEntry(tic.id, { role: 'you', text: 'What is on today?' });
    await appendEntry(tic.id, { role: 'tic', text: 'Nothing much.' });

    const view = await ticView(tic.id);
    expect(view.entries.map((entry) => entry.text)).toEqual(['Started a new conversation.', 'What is on today?', 'Nothing much.']);
    expect(view.conversations).toEqual([{ id: first.id, title: 'Plan my trip to Perth in March, with a budget of two thousand dollars and a list of places to see'.slice(0, 60), at: expect.any(Number), count: 2 }]);
    const past = await ticConversation(tic.id, first.id);
    expect('entries' in past ? past.entries.map((entry) => entry.text) : []).toEqual(['Plan my trip to Perth in March, with a budget of two thousand dollars and a list of places to see', 'Here is a start.']);
    expect(await ticConversation(tic.id, 'nope')).toEqual({ gone: true });
  });
});

describe('the live feed', () => {
  /** Reads frames one at a time from one stream, so the test can act between them. */
  function feed(response: Response) {
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    return {
      async next(): Promise<Record<string, unknown> | null> {
        for (;;) {
          const cut = buffer.indexOf('\n\n');
          if (cut >= 0) {
            const block = buffer.slice(0, cut);
            buffer = buffer.slice(cut + 2);
            if (block.startsWith('data: ')) return JSON.parse(block.slice(6)) as Record<string, unknown>;
            continue;
          }
          const { value, done } = await reader.read();
          if (done) return null;
          buffer += decoder.decode(value, { stream: true });
        }
      },
      async cancel() {
        await reader.cancel();
      },
    };
  }

  it('sends a whole view first, then the words as they come, then the saved reply with no live copy', async () => {
    const tic = await firstTic();
    const release = gate();
    const controller = new AbortController();
    const sent = gate();
    hooks.run = async ({ onDelta }) => {
      await sent.wait;
      onDelta?.('Hello ');
      onDelta?.('there friend');
      await release.wait;
      return turn('Hello there friend, all done.');
    };
    const frames = feed(ticStreamResponse(tic.id, controller.signal));
    const opening = await frames.next();
    expect(opening?.type).toBe('view');
    expect((opening!.view as { live: unknown }).live).toBeNull();
    await say(tic.id, 'hi', 'mac');
    sent.open();
    const deltas: unknown[] = [];
    for (let index = 0; index < 2; index += 1) {
      const frame = await frames.next();
      if (frame?.type === 'delta') deltas.push([frame.at, frame.text]);
    }
    expect(deltas).toEqual([[0, 'Hello '], [6, 'there friend']]);
    release.open();
    let final: Record<string, unknown> | undefined;
    for (let index = 0; index < 40 && !final; index += 1) {
      const frame = await frames.next();
      if (!frame) break;
      if (frame.type === 'view' && (frame.view as { entries: { text: string }[] }).entries.some((entry) => entry.text === 'Hello there friend, all done.')) final = frame;
    }
    expect(final).toBeDefined();
    expect((final!.view as { live: unknown }).live).toBeNull();
    await frames.cancel();
    controller.abort();
    await until(() => !busy(tic.id));
  });

  it('redacts a secret split across pieces before it leaves, on the phone', async () => {
    const tic = await firstTic();
    const release = gate();
    const controller = new AbortController();
    const sent = gate();
    hooks.run = async ({ onDelta }) => {
      await sent.wait;
      onDelta?.('Your key is sk_live_');
      onDelta?.('abcdefghijklmnop1234 and ');
      onDelta?.('that is all for now, thanks');
      await release.wait;
      return turn('Your key is sk_live_abcdefghijklmnop1234 and that is all for now, thanks');
    };
    const frames = feed(ticStreamResponse(tic.id, controller.signal, { redact: redactSecretsDeep }));
    await frames.next();
    await say(tic.id, 'what is my key', 'phone');
    sent.open();
    const seen: Record<string, unknown>[] = [];
    for (let index = 0; index < 5; index += 1) {
      const frame = await frames.next();
      if (frame) seen.push(frame);
    }
    release.open();
    const all = JSON.stringify(seen);
    expect(all).not.toContain('abcdefghijklmnop1234');
    expect(all).toContain('[REDACTED]');
    await frames.cancel();
    controller.abort();
    await until(() => !busy(tic.id));
  });
});

describe('the say reply', () => {
  it('answers queued:false when the message ran at once', async () => {
    const tic = await firstTic();
    hooks.run = async () => turn('Quick.');
    expect(await performTicAction({ do: 'say', tic: tic.id, text: 'hi' }, 'mac')).toEqual({ ok: true, queued: false });
    await until(() => !busy(tic.id));
    void updateState;
  });
});

describe('a channel hears when Tic could not answer', () => {
  it('gets a plain line when the model fails, and nothing when the owner stops', async () => {
    const tic = await firstTic();
    hooks.run = async () => { throw new Error('model down'); };
    // Routines and other callers still get null for a failure, so they can tell it apart from an answer.
    expect(await ask(tic.id, 'are you there?', 'routine')).toBeNull();
    const failed = await ask(tic.id, 'are you there?', 'telegram', {}, { sayFailure: true });
    expect(failed?.text).toBe('Tic could not answer just now. Try again in a moment.');
    expect(failed?.failed).toBe(true);

    hooks.run = async ({ signal }) => new Promise<AssistantTurn>((_, reject) => {
      signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    });
    const asking = ask(tic.id, 'wait', 'telegram', {}, { sayFailure: true });
    await until(() => busy(tic.id), 10_000, 'busy for stop');
    stop(tic.id);
    expect(await asking).toBeNull();
  });
});

describe('queued messages after a restart', () => {
  it('runs a plain message that was waiting when Tic stopped, once the server starts again', async () => {
    const tic = await firstTic();
    await updateState(tic.id, (state) => {
      state.queue = [{ id: 'q_waiting', text: 'Still waiting', at: 1, via: 'mac' }];
    });
    hooks.run = async () => turn('Ran the waiting message.');
    await recoverHands();
    await until(async () => (await readThread(tic.id)).some((entry) => entry.text === 'Ran the waiting message.'), 10_000, 'queued reply');
    expect((await readState(tic.id)).queue ?? []).toEqual([]);
  });
});
