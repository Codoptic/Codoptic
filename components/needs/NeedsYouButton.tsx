'use client';

import { Inbox } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { NEEDS_CHANGED, NeedsYouPanel } from './NeedsYouPanel';

const REFRESH_MS = 30_000;

/** The main menu's "Needs you" entry, with how many things wait. Reads the count on focus, after a change, and every 30 seconds while the page is visible. */
export function NeedsYouButton({ active = false }: { active?: boolean }) {
  const [count, setCount] = useState(0);
  const [open, setOpen] = useState(false);

  const refresh = useCallback(async () => {
    const res = await fetch('/api/needs-you', { cache: 'no-store' }).catch(() => null);
    if (res?.ok) setCount(((await res.json()) as { count: number }).count);
  }, []);

  useEffect(() => {
    void refresh();
    // A hidden page does not ask: it reads again the moment it is shown.
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') void refresh(); }, REFRESH_MS);
    window.addEventListener('focus', refresh);
    const shown = () => { if (document.visibilityState === 'visible') void refresh(); };
    document.addEventListener('visibilitychange', shown);
    window.addEventListener(NEEDS_CHANGED, refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', shown);
      window.removeEventListener(NEEDS_CHANGED, refresh);
    };
  }, [refresh]);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={count ? `Needs you, ${count} waiting` : 'Needs you'}
        aria-current={active ? 'page' : undefined}
        className={`flex h-12 w-full min-w-0 flex-1 whitespace-nowrap flex-col items-center justify-center gap-0.5 rounded-lg px-0.5 text-xs leading-[18px] md:text-[13px] transition-colors duration-150 md:h-[52px] md:flex-none ${active ? 'bg-accent/15 font-semibold text-accent' : 'text-ink-400 hover:bg-ink-800 hover:text-ink-100'}`}
      >
        <span className="relative">
          <Inbox size={20} strokeWidth={1.8} aria-hidden />
          {count > 0 && <span className="absolute -right-3 -top-1.5 min-w-[18px] rounded-full bg-warn px-1 text-center text-[11px] font-semibold leading-[18px] text-ink-950" aria-hidden>{count}</span>}
        </span>
        Needs you
      </button>
      {open && <NeedsYouPanel onClose={() => { setOpen(false); void refresh(); }} />}
    </>
  );
}
