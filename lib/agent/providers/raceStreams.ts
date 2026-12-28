/**
 * Races two routes for the same model's streamed reply and keeps whichever answers first.
 *
 * The first route starts at once. If it has sent nothing but progress (status, attempt) after `hedgeAfterMs`, the second
 * route starts too. The first route to send an answer event (text, reasoning, a tool call or the final turn) wins. The other
 * is aborted and its iterator closed, and none of its events are passed on, so its attempts, statuses and final turn are never
 * reported. The usage record therefore counts only the reply the caller receives.
 *
 * If the first route fails before any answer, the second route starts at once (a plain fallback). Once a route has answered,
 * its errors reach the caller unchanged, because text already shown cannot be taken back. Stopping the consumer (return, break
 * or an aborted signal) aborts every route still running.
 */
import type { ChatWithToolsStreamEvent } from './types';
import { isProgressEvent } from './types';

export interface RaceRoute {
  /** Opens the route's stream. It must end promptly once `signal` aborts. */
  open: (signal: AbortSignal) => AsyncIterable<ChatWithToolsStreamEvent>;
}

export interface RaceOptions {
  /** Silence from the first route, in ms, before the second is started. 0 starts both at once. */
  hedgeAfterMs: number;
  /** The caller's signal: aborting it aborts both routes. */
  signal?: AbortSignal;
  /** A progress event to show when the second route starts. */
  hedgeNote?: string;
}

type ReadResult = { value: ChatWithToolsStreamEvent; done?: false } | { done: true } | { error: unknown };

interface Lane {
  controller: AbortController;
  iterator: AsyncIterator<ChatWithToolsStreamEvent>;
  /** The pending read. It is kept until consumed, so a read that lost the race is not lost or repeated. */
  pending?: Promise<ReadResult>;
  /** Progress events held until the lane is known to win or to fail on its own. */
  held: ChatWithToolsStreamEvent[];
  ended: boolean;
}

export async function* raceFirstAnswer(routes: [RaceRoute, RaceRoute], opts: RaceOptions): AsyncGenerator<ChatWithToolsStreamEvent> {
  const lanes: Lane[] = [];
  let hedgeTimer: ReturnType<typeof setTimeout> | undefined;

  const open = (route: RaceRoute): Lane => {
    const controller = new AbortController();
    const signal = opts.signal ? AbortSignal.any([opts.signal, controller.signal]) : controller.signal;
    const lane: Lane = { controller, iterator: route.open(signal)[Symbol.asyncIterator](), held: [], ended: false };
    lanes.push(lane);
    return lane;
  };
  const read = (lane: Lane): Promise<ReadResult> => {
    lane.pending ??= lane.iterator.next().then(
      (result): ReadResult => (result.done ? { done: true } : { value: result.value }),
      (error: unknown): ReadResult => ({ error }),
    );
    return lane.pending;
  };
  const cancel = (lane: Lane) => {
    if (lane.ended) return;
    lane.ended = true;
    lane.held = [];
    lane.controller.abort();
    // Closing the iterator lets a route that is between reads release its own key, socket and timers.
    void Promise.resolve(lane.iterator.return?.(undefined)).catch(() => {});
  };

  let hedge: Promise<'hedge'> | undefined;
  if (opts.hedgeAfterMs > 0) {
    hedge = new Promise<'hedge'>((resolve) => {
      hedgeTimer = setTimeout(() => resolve('hedge'), opts.hedgeAfterMs);
    });
  }
  let second: Lane | undefined;
  const startSecond = (): ChatWithToolsStreamEvent | undefined => {
    hedge = undefined;
    second = open(routes[1]);
    return opts.hedgeNote ? { type: 'status', message: opts.hedgeNote } : undefined;
  };

  let winner: Lane | undefined;
  let lastError: unknown;
  let failed = false;
  try {
    const first = open(routes[0]);
    if (!hedge) {
      const note = startSecond();
      if (note) yield note;
    }

    // Phase 1: nobody has answered yet.
    while (!winner) {
      if (!second && first.ended) {
        const note = startSecond();
        if (note) yield note;
      }
      const live = lanes.filter((lane) => !lane.ended);
      if (!live.length) {
        failed = true;
        throw lastError ?? new Error('Neither route answered.');
      }
      const candidates: Array<Promise<{ lane: Lane; result: ReadResult } | 'hedge'>> = live.map((lane) => read(lane).then((result) => ({ lane, result })));
      if (hedge) candidates.push(hedge);
      const picked = await Promise.race(candidates);
      if (picked === 'hedge') {
        const note = startSecond();
        if (note) yield note;
        continue;
      }
      const { lane, result } = picked;
      lane.pending = undefined;
      if ('error' in result) {
        lane.ended = true;
        lastError = result.error;
        yield* lane.held.splice(0);
        continue;
      }
      if (result.done) {
        lane.ended = true;
        yield* lane.held.splice(0);
        continue;
      }
      if (isProgressEvent(result.value)) {
        lane.held.push(result.value);
        continue;
      }
      winner = lane;
      for (const other of lanes) if (other !== winner) cancel(other);
      yield* winner.held.splice(0);
      yield result.value;
    }

    // Phase 2: the winner alone. Its errors reach the caller, because it has already shown output.
    for (;;) {
      const result = await read(winner);
      winner.pending = undefined;
      if ('error' in result) throw result.error;
      if (result.done) break;
      yield result.value;
    }
    winner.ended = true;
  } finally {
    // The consumer stopped early, or a route failed: nothing still running may keep going.
    if (hedgeTimer) clearTimeout(hedgeTimer);
    for (const lane of lanes) cancel(lane);
    void failed;
  }
}
