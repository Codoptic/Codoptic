'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { formatTokens } from '@/lib/analytics/format';

/** Today's tokens, from the usage record, as one line. A click opens Analytics. Nothing shows when the record cannot be read. */
export function TodayTokens() {
  const [tokens, setTokens] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    const load = () =>
      fetch('/api/analytics/usage?days=1', { cache: 'no-store' })
        .then((response) => (response.ok ? (response.json() as Promise<{ totals?: { tokens?: number } }>) : null))
        .then((body) => {
          if (live && body?.totals) setTokens(body.totals.tokens ?? 0);
        })
        .catch(() => undefined);
    void load();
    const timer = setInterval(() => void load(), 60_000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, []);
  if (tokens === null) return null;
  return (
    <Link href="/analytics" className="ui-target flex min-h-9 items-center rounded-md px-2 text-[13px] text-ink-400 hover:text-ink-100" title="Open Analytics">
      Today: {formatTokens(tokens)} tokens
    </Link>
  );
}
