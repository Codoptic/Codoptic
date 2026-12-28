/**
 * The live feed a screen follows: one text/event-stream per open screen. The first frame is the whole view; after that come
 * the words of the reply as they are written, the tool steps, and a whole view again whenever what a screen shows changed.
 *
 * Frames are built in the order the events happened, so each delta's `at` is the length of the live text the screen already
 * holds. When `redact` is given (the phone), the words are held back until three words later, so a secret cut across two
 * pieces is still seen whole and redacted before it leaves the Mac.
 */
import { createSafeSseWriter, SSE_KEEPALIVE_FRAME, SSE_KEEPALIVE_MS, type SafeSseWriter } from '@/lib/code-space/runtime/safeSseWriter';
import { redactSecretText } from '@/lib/security/secrets';
import { liveOf, subscribe, type LiveSnapshot, type LiveStep, type TicEvent } from './live';
import { ticView, type TicView } from './service';

export interface StreamOptions {
  /** Applied to every frame before it is sent. The phone passes its redaction here, and words are then held back. */
  redact?: (frame: unknown) => unknown;
}

/** Words kept back at the end of live text while it is still being written, so a secret is never split. */
const HELD_WORDS = 3;
/** Debounce for view frames, so a burst of saves sends one view. */
const VIEW_DELAY_MS = 25;

/** How far the live text may be sent: everything, or everything but the last few words when redacting. */
function sendableUpTo(raw: string, holdBack: boolean): number {
  if (!holdBack) return raw.length;
  const starts = [...raw.matchAll(/\S+/g)].map((match) => match.index ?? 0);
  return starts.length <= HELD_WORDS ? 0 : starts[starts.length - HELD_WORDS]!;
}

interface Mirror {
  turn: string | null;
  via: LiveSnapshot['via'];
  startedAt: number;
  steps: LiveStep[];
  /** The live text as it was received. */
  raw: string;
  /** How much of `raw` has been sent. */
  sent: number;
  /** What the screen holds: the sent text, redacted when the stream redacts. */
  shown: string;
}

const EMPTY_MIRROR = (): Mirror => ({ turn: null, via: 'mac', startedAt: 0, steps: [], raw: '', sent: 0, shown: '' });

/** Opens a feed for one Tic. The returned Response ends when the client goes away. */
export function ticStreamResponse(wanted: string | undefined, signal: AbortSignal, options: StreamOptions = {}): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const writer = createSafeSseWriter(controller, signal);
      void openFeed(wanted, writer, signal, options).catch(() => writer.close());
    },
    cancel() {
      // The client has gone: the feed closes itself through the abort signal.
    },
  });
  return new Response(body, {
    headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no' },
  });
}

async function openFeed(wanted: string | undefined, writer: SafeSseWriter, signal: AbortSignal, options: StreamOptions): Promise<void> {
  const first = await ticView(wanted);
  if (signal.aborted) return writer.close();
  const ticId = first.tic.id;
  const holdBack = options.redact !== undefined;
  const mirror = EMPTY_MIRROR();
  const send = (frame: unknown) => writer.write(`data: ${JSON.stringify(options.redact ? options.redact(frame) : frame)}\n\n`);

  const applyLive = (turn: string | null, via: LiveSnapshot['via'], startedAt: number, steps: LiveStep[]) => {
    mirror.turn = turn;
    mirror.via = via;
    mirror.startedAt = startedAt;
    mirror.steps = steps;
  };
  const resetText = () => {
    mirror.raw = '';
    mirror.sent = 0;
    mirror.shown = '';
  };
  // The screen's live copy starts from what is running right now.
  const now = liveOf(ticId);
  if (now) {
    applyLive(now.turn, now.via, now.startedAt, now.steps);
    mirror.raw = now.text;
    mirror.sent = sendableUpTo(now.text, holdBack);
    mirror.shown = holdBack ? redactSecretText(now.text.slice(0, mirror.sent)) : now.text.slice(0, mirror.sent);
  }

  const viewFrame = (view: TicView) => ({
    type: 'view',
    view: { ...view, live: mirror.turn ? { turn: mirror.turn, via: mirror.via, text: mirror.shown, steps: mirror.steps, startedAt: mirror.startedAt } : null },
  });

  let timer: ReturnType<typeof setTimeout> | null = null;
  let viewing = false;
  let again = false;
  let closed = false;

  const sendView = async () => {
    if (viewing) {
      again = true;
      return;
    }
    viewing = true;
    try {
      do {
        again = false;
        const view = await ticView(ticId);
        if (!closed) send(viewFrame(view));
      } while (again && !closed);
    } catch {
      // A view that could not be read is sent again at the next change.
    } finally {
      viewing = false;
    }
  };
  const scheduleView = () => {
    if (timer || closed) return;
    timer = setTimeout(() => {
      timer = null;
      void sendView();
    }, VIEW_DELAY_MS);
  };

  const onEvent = (event: TicEvent) => {
    if (closed) return;
    switch (event.type) {
      case 'changed':
        scheduleView();
        return;
      case 'delta': {
        if (mirror.turn !== event.turn) {
          const running = liveOf(ticId);
          applyLive(event.turn, running?.via ?? 'mac', running?.startedAt ?? Date.now(), running?.steps ?? []);
          resetText();
        }
        mirror.raw += event.text;
        const upTo = sendableUpTo(mirror.raw, holdBack);
        if (upTo <= mirror.sent) return;
        mirror.sent = upTo;
        // Redacting the whole of what is sendable keeps a label and its secret together.
        const clean = holdBack ? redactSecretText(mirror.raw.slice(0, upTo)) : mirror.raw.slice(0, upTo);
        if (clean.startsWith(mirror.shown)) {
          const piece = clean.slice(mirror.shown.length);
          mirror.shown = clean;
          if (piece) send({ type: 'delta', turn: event.turn, at: clean.length - piece.length, text: piece });
        } else {
          // Something already on the screen now reads as part of a secret: send the whole text afresh.
          mirror.shown = clean;
          send({ type: 'step', turn: event.turn, live: { turn: event.turn, via: mirror.via, text: clean, steps: mirror.steps, startedAt: mirror.startedAt } });
        }
        return;
      }
      case 'settled':
        // The reply was saved, so its words are no longer live.
        resetText();
        return;
      case 'step': {
        applyLive(event.turn, event.via, event.startedAt, event.steps);
        send({ type: 'step', turn: event.turn, live: { turn: event.turn, via: event.via, text: mirror.shown, steps: event.steps, startedAt: event.startedAt } });
        return;
      }
      case 'ended':
        applyLive(null, 'mac', 0, []);
        resetText();
        return;
    }
  };

  const unsubscribe = subscribe(ticId, onEvent);
  const keepalive = setInterval(() => writer.write(SSE_KEEPALIVE_FRAME), SSE_KEEPALIVE_MS);
  const close = () => {
    if (closed) return;
    closed = true;
    unsubscribe();
    clearInterval(keepalive);
    if (timer) clearTimeout(timer);
    writer.close();
  };
  signal.addEventListener('abort', close, { once: true });

  send(viewFrame(first));
  // Anything that changed while the first view was read is sent again.
  scheduleView();
}
