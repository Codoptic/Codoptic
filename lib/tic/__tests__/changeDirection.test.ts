/** Stop, Change direction, and the run list: the abort path, the order messages run in, and the live steps. */
import { describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers/types';
import { performTicAction, ticView } from '../api';
import { busy, endTurn, liveOf, recentRunsOf, startTurn, stepEnd, stepStart } from '../live';
import { redirect, say, stop } from '../service';
import { firstTic, readState, readThread } from '../store';
import { call, turn, useStateDir } from './adversary-harness';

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

const MARKERS = ['FIRST-MSG', 'NOW-MSG', 'LATER-MSG'] as const;

/** The message a model call is answering: the marker that appears last in what it was sent. */
function answering(messages: unknown[]): string {
  const text = JSON.stringify(messages);
  return MARKERS.map((marker) => ({ marker, at: text.lastIndexOf(marker) })).sort((a, b) => b.at - a.at)[0]!.marker;
}

/** A run that waits until its signal aborts, as a slow model would. Reports when it started and what it was answering. */
function slowRun(started: string[], signalOf: { signal?: AbortSignal }) {
  hooks.run = async ({ messages, signal }) => {
    signalOf.signal = signal;
    started.push(answering(messages));
    if (answering(messages) !== 'FIRST-MSG') return turn(`Done with ${answering(messages)}.`);
    return new Promise<AssistantTurn>((_, reject) => {
      signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    });
  };
}

describe('stop', () => {
  it('ends the run through its abort signal and keeps it as stopped in the run list', async () => {
    const tic = await firstTic();
    const started: string[] = [];
    const seen: { signal?: AbortSignal } = {};
    slowRun(started, seen);
    await say(tic.id, 'FIRST-MSG wait', 'mac');
    await until(() => started.length === 1 && busy(tic.id), 10_000, 'run started');
    await stop(tic.id);
    expect(seen.signal?.aborted).toBe(true);
    await until(() => !busy(tic.id), 10_000, 'run ended');
    const runs = (await ticView(tic.id)).recent;
    expect(runs[0]?.outcome).toBe('stopped');
    expect(runs[0]?.via).toBe('mac');
  });
});

describe('change direction', () => {
  it('stops the run, then runs the new words before the ones already queued', async () => {
    const tic = await firstTic();
    const started: string[] = [];
    const seen: { signal?: AbortSignal } = {};
    slowRun(started, seen);
    await say(tic.id, 'FIRST-MSG wait', 'mac');
    await until(() => started.length === 1 && busy(tic.id), 10_000, 'first run started');
    expect(await say(tic.id, 'LATER-MSG after', 'phone')).toEqual({ queued: true });
    expect(await redirect(tic.id, 'NOW-MSG instead', 'phone')).toEqual({ queued: true });
    expect(seen.signal?.aborted).toBe(true);
    await until(async () => !busy(tic.id) && (await readState(tic.id)).queue?.length === 0 && started.length === 3, 10_000, 'all ran');
    expect(started).toEqual(['FIRST-MSG', 'NOW-MSG', 'LATER-MSG']);
    const recent = await readThread(tic.id);
    expect(recent.some((entry) => entry.role === 'note' && entry.text.startsWith('Changed direction.'))).toBe(true);
    // Newest first: the later message, the new direction, then the run that was stopped.
    expect((await ticView(tic.id)).recent.map((run) => run.outcome).slice(0, 3)).toEqual(['done', 'done', 'redirected']);
  });

  it('sends at once when nothing is running', async () => {
    const tic = await firstTic();
    hooks.run = async () => turn('Quiet reply.');
    expect(await performTicAction({ do: 'redirect', tic: tic.id, text: 'hello there' }, 'mac')).toEqual({ ok: true, queued: false });
    await until(() => !busy(tic.id), 10_000, 'quiet run ended');
  });
});

describe('live steps and the run list', () => {
  it('shows a step as running until its tool finishes, and names who started the run', async () => {
    const tic = await firstTic();
    const turnState = startTurn(tic.id, 'telegram');
    stepStart(tic.id, 's1', 'remember');
    const running = liveOf(tic.id);
    expect(running?.via).toBe('telegram');
    expect(running?.steps).toEqual([{ id: 's1', tool: 'remember', done: false }]);
    stepEnd(tic.id, 's1', false);
    expect(liveOf(tic.id)?.steps[0]?.done).toBe(true);
    endTurn(tic.id, turnState, 'done');
    expect(liveOf(tic.id)).toBeNull();
  });

  it('keeps only the newest finished runs, with step names and outcomes and no words of the tool', async () => {
    const tic = await firstTic();
    for (let index = 0; index < 10; index += 1) {
      const run = startTurn(tic.id, index % 2 ? 'routine' : 'mac');
      stepStart(tic.id, `x${index}`, 'remember');
      stepEnd(tic.id, `x${index}`, index === 9);
      endTurn(tic.id, run, index === 9 ? 'failed' : 'done');
    }
    const runs = recentRunsOf(tic.id);
    expect(runs).toHaveLength(8);
    expect(runs[0]?.outcome).toBe('failed');
    expect(runs[0]?.steps).toEqual([{ tool: 'remember', status: 'failed' }]);
    expect(Object.keys(runs[0]!)).not.toContain('text');
  });
});
