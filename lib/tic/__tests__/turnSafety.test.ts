// @vitest-environment node
/** Pause, Stop, learning privacy and the phone stream, each against a way it once went wrong. Fakes only. */
import { describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers/types';
import { redactSecretsDeep } from '@/lib/security/secrets';
import { call, scripted, turn, useStateDir } from './adversary-harness';
import { learnFrom } from '../learn';
import { busy, endTurn, liveDelta, startTurn } from '../live';
import { changeSettings, say, stop, ticView as viewOf } from '../service';
import { appendEntry, firstTic, readState, readThread } from '../store';
import { ticStreamResponse } from '../stream';

type Run = (input: { signal?: AbortSignal }) => Promise<AssistantTurn>;
const hooks = vi.hoisted(() => ({ run: null as Run | null }));

vi.mock('../model', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../model')>();
  return {
    ...actual,
    cloudSession: () => ({ id: 'fake', model: 'fake', apiKey: '' }),
    localSession: async () => null,
    ticModel: () => async (_messages: unknown[], _tools: unknown[], _facts: unknown, signal?: AbortSignal) => {
      if (!hooks.run) throw new Error('no fake model set');
      return hooks.run({ signal });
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

async function until(check: () => boolean | Promise<boolean>, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('timed out');
}
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('Pause pressed during a running turn', () => {
  it('does not run the next tool step or call the model again once Pause is pressed', async () => {
    const tic = await firstTic();
    const started = gate();
    const release = gate();
    let calls = 0;
    hooks.run = async () => {
      calls += 1;
      if (calls === 1) {
        started.open();
        await release.wait;
        return turn('', [call('c1', 'list_memory')]);
      }
      return turn('Done.');
    };
    await say(tic.id, 'what do you remember?', 'mac');
    await until(() => started.isOpen() && busy(tic.id));

    await changeSettings(tic.id, { paused: true });
    release.open();
    await until(() => !busy(tic.id));
    await wait(50);

    // Pause says: "It does nothing by itself and answers nothing until you resume."
    const thread = await readThread(tic.id);
    expect(thread.some((entry) => entry.role === 'tool' && entry.toolName === 'list_memory')).toBe(false);
    expect(calls).toBe(1);
  });
});

describe('Stop with a message waiting in the queue', () => {
  it('does not start the waiting message by itself after Stop, and hands its words back', async () => {
    const tic = await firstTic();
    const started = gate();
    let calls = 0;
    hooks.run = async ({ signal }) => {
      calls += 1;
      if (calls === 1) {
        started.open();
        await new Promise<void>((_resolve, reject) => signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true }));
      }
      return turn('Ran the second one.');
    };
    await say(tic.id, 'first', 'mac');
    await until(() => started.isOpen() && busy(tic.id));
    expect(await say(tic.id, 'second: delete the drafts', 'phone')).toEqual({ queued: true });

    expect(await stop(tic.id)).toEqual(['second: delete the drafts']);
    await until(() => !busy(tic.id));
    await wait(300);

    expect(calls).toBe(1);
    expect((await viewOf(tic.id)).queued).toEqual([]);
  });
});

describe('Learning from the person’s words', () => {
  it('sends a typed message from a private conversation only to the local model', async () => {
    const id = (await firstTic()).id;
    await appendEntry(id, { role: 'tool', toolCallId: 't1', toolName: 'mail_search', text: 'Invoice from Acme: $4,200', private: true });
    await appendEntry(id, { role: 'tic', text: 'Found the Acme invoice.' });
    await appendEntry(id, { role: 'you', text: 'Acme is my biggest client, so keep their rate where it is.', via: 'mac' });
    const { model, seen } = scripted([turn('', [call('l1', 'learned', { items: ['Acme is the biggest client'] })])]);

    await learnFrom(id, { model });

    expect(seen[0]!.facts.private).toBe(true);
  });

  it('keeps an item learned from a private conversation marked private', async () => {
    const id = (await firstTic()).id;
    await appendEntry(id, { role: 'tool', toolCallId: 't1', toolName: 'mail_search', text: 'Invoice from Acme: $4,200', private: true });
    await appendEntry(id, { role: 'you', text: 'Acme is my biggest client, so keep their rate where it is.', via: 'mac' });
    const { model } = scripted([turn('', [call('l1', 'learned', { items: ['Acme is the biggest client'] })])]);

    await learnFrom(id, { model });

    const state = await readState(id);
    expect(state.memory).toEqual([expect.objectContaining({ text: 'Acme is the biggest client', private: true })]);
  });
});

describe('Phone live stream', () => {
  it('never sends a secret that arrives split across pieces of a reply', async () => {
    const tic = await firstTic();
    const controller = new AbortController();
    const frames: string[] = [];
    const response = ticStreamResponse(tic.id, controller.signal, { redact: redactSecretsDeep });
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    const reading = (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) return;
          frames.push(decoder.decode(value, { stream: true }));
        }
      } catch {
        // The stream was closed on purpose.
      }
    })();
    await wait(100);

    const running = startTurn(tic.id, 'mac');
    liveDelta(tic.id, 'Your key is sk-ant-api03-');
    liveDelta(tic.id, 'ABCDEFGHIJKL0123456789 keep it safe. Thanks for asking today ');
    await wait(150);
    endTurn(tic.id, running, 'done');
    await wait(100);
    controller.abort();
    await Promise.race([reading, wait(500)]);

    expect(frames.join('')).not.toContain('ABCDEFGHIJKL0123456789');
  });
});
