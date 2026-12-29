'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ActResult } from '@/lib/remote/types';
import { requestId, send } from './connection';
import { heldQueue, saveHeldQueue, type Held } from './kept';

/**
 * Messages written while the line is down, for any session. They go one at a time, in the order written, as soon as the line is back,
 * whichever screen is open. A message leaves the queue only when it was sent or the person discarded it.
 */
export function useHeld(live: boolean, onSaid: (result: ActResult) => void) {
  const [held, setHeld] = useState<Held[]>(() => heldQueue());
  const flying = useRef(false);
  const told = useRef(onSaid);
  useLayoutEffect(() => {
    told.current = onSaid;
  });

  const store = (next: Held[]): Held[] => {
    saveHeldQueue(next);
    return next;
  };

  useEffect(() => {
    const first = held[0];
    if (!live || !first || flying.current) return;
    flying.current = true;
    void send('act', { do: 'say', runId: first.runId, text: first.text }, first.requestId).then((result) => {
      flying.current = false;
      // The line dropped again: the message stays in the queue for the next time it is back.
      if (!result.ok && result.code === 'no_line') return;
      setHeld((now) => store(now.filter((item) => item.requestId !== first.requestId)));
      told.current(result);
    });
  }, [live, held]);

  const hold = useCallback((runId: string, sessionId: string, text: string) => {
    setHeld((now) => store([...now, { requestId: requestId(), runId, sessionId, text, at: Date.now() }]));
  }, []);

  const discard = useCallback((sessionId: string) => {
    setHeld((now) => store(now.filter((item) => item.sessionId !== sessionId)));
  }, []);

  return { held, hold, discard };
}
