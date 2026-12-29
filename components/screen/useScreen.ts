'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ControlMode, Frame, PersonInput, ScreenMessage, ScreenState } from '@/lib/live-view/types';

const NOTHING: ScreenState = { sources: [], current: null, mode: 'agent', doing: null, waiting: false };
/** Moves are sent this often at most, one request at a time, so clicks keep their order. */
const SEND_MS = 40;
/** How long the line may stay down before the page says it has stopped, rather than retrying quietly. */
const STOP_MS = 8_000;
/** An event source's readyState once the browser has given up on it (EventSource.CLOSED). */
const CLOSED = 2;

export interface Screen {
  state: ScreenState;
  /** The page's own size, for turning a place on the picture into a place on the page. */
  size: { width: number; height: number } | null;
  over: boolean;
  lost: boolean;
  /** The line has been down too long to be retried quietly: the page says so and offers `retry`. */
  stopped: boolean;
  retry: () => void;
  problem: string | null;
  setMode: (mode: ControlMode) => void;
  pick: (source: string) => void;
  reveal: () => void;
  skip: () => void;
  input: (input: PersonInput) => void;
}

/** The live view's line. Pictures go straight to `paint`: drawing them through React would redraw the page a dozen times a second. */
export function useScreen(address: string | null, paint: (frame: Frame) => void): Screen {
  const [state, setState] = useState<ScreenState>(NOTHING);
  const [size, setSize] = useState<Screen['size']>(null);
  const [over, setOver] = useState(false);
  const [lost, setLost] = useState(false);
  const [stopped, setStopped] = useState(false);
  const reopen = useRef<() => void>(() => undefined);
  const [problem, setProblem] = useState<string | null>(null);
  const draw = useRef(paint);
  useLayoutEffect(() => {
    draw.current = paint;
  });
  const shown = useRef<string | null>(null);

  useEffect(() => {
    setState(NOTHING);
    setSize(null);
    shown.current = null;
    setOver(false);
    setStopped(false);
    if (!address) return;
    let source: EventSource | null = null;
    let stopTimer: ReturnType<typeof setTimeout> | undefined;
    const open = () => {
      source?.close();
      source = null;
      if (document.hidden) return;
      source = new EventSource(address);
      source.onopen = () => {
        clearTimeout(stopTimer);
        stopTimer = undefined;
        setLost(false);
        setStopped(false);
      };
      source.onerror = () => {
        setLost(true);
        // A closed line is not retried by the browser at all, so it is stopped at once. The browser reports every try that
        // fails, so the time counts from the first one.
        if (source?.readyState === CLOSED) setStopped(true);
        else stopTimer ??= setTimeout(() => setStopped(true), STOP_MS);
      };
      source.onmessage = (event: MessageEvent<string>) => {
        const message = JSON.parse(event.data) as ScreenMessage;
        if (message.type === 'state') {
          setState(message.state);
          const { current } = message.state;
          // Another page: the last one's picture and size would send clicks to the wrong place.
          if (current && shown.current && current !== shown.current) setSize(null);
          shown.current = current ?? shown.current;
          if (message.state.sources.length) setOver(false);
        } else if (message.type === 'ended') {
          setState(NOTHING);
          setOver(true);
          source?.close();
        } else if (message.source === shown.current) {
          const { width, height } = message.frame;
          setSize((now) => (now?.width === width && now.height === height ? now : { width, height }));
          draw.current(message.frame);
        }
      };
    };
    open();
    reopen.current = open;
    // Nobody is looking at a hidden page, so it asks for no pictures.
    document.addEventListener('visibilitychange', open);
    return () => {
      clearTimeout(stopTimer);
      document.removeEventListener('visibilitychange', open);
      source?.close();
    };
  }, [address]);

  const post = useCallback(async (body: object) => {
    if (!address) return;
    const response = await fetch(address, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(30_000) }).catch(() => null);
    const answer = response?.ok ? null : ((await response?.json().catch(() => null)) as { error?: string | { message?: string } } | null);
    setProblem(response?.ok ? null : (typeof answer?.error === 'string' ? answer.error : answer?.error?.message) ?? 'Codoptic did not answer. Try again.');
  }, [address]);

  const queue = useRef<PersonInput[]>([]);
  const sending = useRef(false);
  const input = useCallback((next: PersonInput) => {
    const last = queue.current.at(-1);
    // Only where the pointer ended up matters, not every place on the way.
    if (last && (next.kind === 'move' || next.kind === 'drag') && last.kind === next.kind) queue.current[queue.current.length - 1] = next;
    else if (last?.kind === 'wheel' && next.kind === 'wheel') queue.current[queue.current.length - 1] = { ...next, dx: last.dx + next.dx, dy: last.dy + next.dy };
    else if (last?.kind === 'text' && next.kind === 'text') queue.current[queue.current.length - 1] = { kind: 'text', text: last.text + next.text };
    else queue.current.push(next);
    if (sending.current) return;
    sending.current = true;
    void (async () => {
      while (queue.current.length) {
        await new Promise((resolve) => setTimeout(resolve, SEND_MS));
        await post({ do: 'input', inputs: queue.current.splice(0, 60) });
      }
      sending.current = false;
    })();
  }, [post]);

  const retry = useCallback(() => {
    setStopped(false);
    setLost(false);
    reopen.current();
  }, []);

  return {
    state, size, over, lost, stopped, retry, problem, input,
    setMode: useCallback((mode) => void post({ do: 'mode', mode }), [post]),
    pick: useCallback((source) => void post({ do: 'pick', source }), [post]),
    reveal: useCallback(() => void post({ do: 'reveal' }), [post]),
    skip: useCallback(() => void post({ do: 'skip' }), [post]),
  };
}
