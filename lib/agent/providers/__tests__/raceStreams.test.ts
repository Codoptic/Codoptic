import { afterEach, describe, expect, it } from 'vitest';
import { raceFirstAnswer, type RaceRoute } from '../raceStreams';
import type { ChatWithToolsStreamEvent } from '../types';

/** A route that sends its events at the given delays, then ends. Records whether its signal was aborted and whether it was closed. */
function route(script: Array<{ at: number; event: ChatWithToolsStreamEvent | Error }>) {
  const state = { aborted: false, closed: false, opened: 0 };
  const open: RaceRoute['open'] = (signal) => {
    state.opened += 1;
    return (async function* () {
      try {
        const started = Date.now();
        for (const step of script) {
          const wait = step.at - (Date.now() - started);
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(resolve, Math.max(0, wait));
            signal.addEventListener('abort', () => {
              clearTimeout(timer);
              reject(new DOMException('Aborted', 'AbortError'));
            }, { once: true });
          });
          if (step.event instanceof Error) throw step.event;
          yield step.event;
        }
      } finally {
        state.closed = true;
        state.aborted = signal.aborted;
      }
    })();
  };
  return { route: { open } as RaceRoute, state };
}

const status = (message: string): ChatWithToolsStreamEvent => ({ type: 'status', message });
const attempt = (outcome: 'failed' | 'answered'): ChatWithToolsStreamEvent => ({ type: 'attempt', attempt: { provider: 'nvidia', model: 'm', outcome, ms: 1 } });
const text = (delta: string): ChatWithToolsStreamEvent => ({ type: 'text_delta', delta });
const final = (t: string): ChatWithToolsStreamEvent => ({ type: 'final', turn: { text: t, toolCalls: [], stopReason: 'end_turn' } });

async function collect(stream: AsyncIterable<ChatWithToolsStreamEvent>) {
  const events: ChatWithToolsStreamEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

const controllers: AbortController[] = [];
afterEach(() => controllers.splice(0).forEach((c) => c.abort()));

describe('raceFirstAnswer', () => {
  it('never starts the second route when the first answers before the hedge', async () => {
    const a = route([{ at: 5, event: text('a') }, { at: 10, event: final('a') }]);
    const b = route([{ at: 5, event: text('b') }]);
    const events = await collect(raceFirstAnswer([a.route, b.route], { hedgeAfterMs: 200 }));
    expect(events).toEqual([text('a'), final('a')]);
    expect(b.state.opened).toBe(0);
  });

  it('starts the second route after silence and keeps the one that answers first, aborting the other', async () => {
    const slow = route([{ at: 500, event: status('slow progress') }, { at: 900, event: text('slow') }, { at: 950, event: final('slow') }]);
    const quick = route([{ at: 5, event: attempt('answered') }, { at: 10, event: text('quick') }, { at: 20, event: final('quick') }]);
    const events = await collect(raceFirstAnswer([slow.route, quick.route], { hedgeAfterMs: 50, hedgeNote: 'hedged' }));
    expect(events).toEqual([status('hedged'), attempt('answered'), text('quick'), final('quick')]);
    expect(slow.state.aborted).toBe(true);
    expect(slow.state.closed).toBe(true);
    expect(quick.state.aborted).toBe(false);
  });

  it('drops the events of a route that loses, including its failed attempts and final turn', async () => {
    const first = route([{ at: 0, event: attempt('failed') }, { at: 500, event: text('late') }]);
    const second = route([{ at: 80, event: text('fast') }, { at: 90, event: final('fast') }]);
    const events = await collect(raceFirstAnswer([first.route, second.route], { hedgeAfterMs: 30 }));
    expect(events).toEqual([text('fast'), final('fast')]);
  });

  it('starts the second route at once when the first fails before any answer, and throws only if both fail', async () => {
    const boom = new Error('504 first');
    const first = route([{ at: 0, event: boom }]);
    const second = route([{ at: 5, event: text('ok') }, { at: 10, event: final('ok') }]);
    expect(await collect(raceFirstAnswer([first.route, second.route], { hedgeAfterMs: 10_000 }))).toEqual([text('ok'), final('ok')]);

    const bad = route([{ at: 0, event: new Error('x') }]);
    const worse = route([{ at: 5, event: new Error('y') }]);
    await expect(collect(raceFirstAnswer([bad.route, worse.route], { hedgeAfterMs: 10_000 }))).rejects.toThrow('y');
  });

  it('passes an error through once a route has answered, because the shown text cannot be taken back', async () => {
    const winner = route([{ at: 0, event: text('part') }, { at: 20, event: new Error('cut off') }]);
    const other = route([{ at: 500, event: text('never') }]);
    await expect(collect(raceFirstAnswer([winner.route, other.route], { hedgeAfterMs: 5 }))).rejects.toThrow('cut off');
  });

  it('aborts both routes when the caller stops reading', async () => {
    const a = route([{ at: 0, event: text('a') }, { at: 1_000, event: final('a') }]);
    const b = route([{ at: 1_000, event: final('b') }]);
    const stream = raceFirstAnswer([a.route, b.route], { hedgeAfterMs: 0 });
    const it = stream[Symbol.asyncIterator]();
    expect((await it.next()).value).toEqual(text('a'));
    await it.return!(undefined);
    expect(a.state.aborted).toBe(true);
    expect(b.state.aborted).toBe(true);
  });

  it('aborts both routes when the caller signal aborts', async () => {
    const controller = new AbortController();
    controllers.push(controller);
    const a = route([{ at: 1_000, event: final('a') }]);
    const b = route([{ at: 1_000, event: final('b') }]);
    const pending = collect(raceFirstAnswer([a.route, b.route], { hedgeAfterMs: 5, signal: controller.signal }));
    setTimeout(() => controller.abort(), 30);
    await expect(pending).rejects.toThrow();
    expect(a.state.aborted).toBe(true);
    expect(b.state.aborted).toBe(true);
  });
});
