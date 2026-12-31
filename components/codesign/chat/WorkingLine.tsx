'use client';

import { useEffect, useState } from 'react';

/** Says the agent is at work, and for how long. The seconds are not read out, only that it started. */
export function WorkingLine({ since }: { since: number }) {
  const [now, setNow] = useState(since);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [since]);
  const seconds = Math.max(0, Math.floor((now - since) / 1000));
  return (
    <p className="text-sm text-ink-300">
      <span role="status">Working on it</span>
      <span aria-hidden className="ml-1.5 tabular-nums text-ink-400">{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</span>
    </p>
  );
}
