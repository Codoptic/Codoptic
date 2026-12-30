/** Chat channels while Tic works: a stop word stops at once, any other message changes direction and its reply still reaches the channel. */
import { describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers/types';
import { ticView } from '../api';
import { busy } from '../live';
import { channelMessage, say } from '../service';
import { firstTic, readState } from '../store';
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
vi.mock('../connectors/mcp', () => ({ mcpTools: async () => [] }));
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

  it('turns any other message into a change of direction and gives the channel its reply', async () => {
    const tic = await firstTic();
    const started: string[] = [];
    const signals: AbortSignal[] = [];
    slowFirstRun(started, signals);
    await say(tic.id, 'FIRST-MSG wait', 'mac');
    await until(() => started.length === 1 && busy(tic.id), 10_000, 'first run started');
    const outcome = await channelMessage(tic.id, "Don't stop. NOW-MSG switch to the invoice", 'telegram', {});
    expect(outcome.text).toBe('Got it, changing direction.');
    expect(signals[0]?.aborted).toBe(true);
    await expect(outcome.reply).resolves.toMatchObject({ role: 'tic', text: 'Done with NOW-MSG.' });
  });

  it('asks as normal when nothing is running, so a stop word is an ordinary message then', async () => {
    const tic = await firstTic();
    hooks.run = async () => turn('Quiet reply.');
    const reply = await channelMessage(tic.id, 'stop', 'telegram', {}, {}, async () => ({ id: 'e9', at: 9, role: 'tic', text: 'Asked.' }));
    await expect(reply.reply).resolves.toMatchObject({ text: 'Asked.' });
    expect(reply.text).toBeUndefined();
  });
});
