'use client';

import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { EarlierView } from '@/lib/remote/types';

/** The runs before the one on the screen, read one at a time as the reader scrolls up. What is being read stays where it is. */
export function useEarlier(runId: string, box: RefObject<HTMLElement | null>) {
  const [parts, setParts] = useState<EarlierView[]>([]);
  const [state, setState] = useState<'idle' | 'reading' | 'failed'>('idle');
  const reading = useRef(false);
  const fromEnd = useRef<number | null>(null);
  const oldest = parts[0]?.runId ?? runId;

  const read = async () => {
    if (reading.current) return;
    reading.current = true;
    setState('reading');
    try {
      const answer = await fetch(`/api/phone/runs/${encodeURIComponent(oldest)}/earlier`);
      if (!answer.ok && answer.status !== 404) throw new Error();
      const part: EarlierView = answer.ok ? await answer.json() : { runId: '', items: [], more: false };
      const el = box.current;
      fromEnd.current = el ? el.scrollHeight - el.scrollTop : null;
      setParts((now) => [part, ...now]);
      setState('idle');
    } catch {
      setState('failed');
    } finally {
      reading.current = false;
    }
  };

  useLayoutEffect(() => {
    if (box.current && fromEnd.current !== null) box.current.scrollTo({ top: box.current.scrollHeight - fromEnd.current, behavior: 'instant' });
    fromEnd.current = null;
  }, [parts, box]);

  return { parts, more: parts[0]?.more ?? true, state, read };
}
