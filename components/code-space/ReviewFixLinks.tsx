'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';

interface FixLink { reviewId: string; title: string; sessionId: string; state: string }

const MARK = 'codoptic:reviewed-conversations';

/** Remembers, on this Mac's page, that a review or an audit was started from a conversation. Only those are looked up. */
export function markConversationReviewed(sessionId: string): void {
  try {
    const set = new Set<string>(JSON.parse(localStorage.getItem(MARK) ?? '[]') as string[]);
    set.add(sessionId);
    localStorage.setItem(MARK, JSON.stringify([...set].slice(-200)));
  } catch {
    // Storage is not available: the link is then not shown here.
  }
}

const wasReviewed = (sessionId: string): boolean => {
  try {
    return (JSON.parse(localStorage.getItem(MARK) ?? '[]') as string[]).includes(sessionId);
  } catch {
    return false;
  }
};

/**
 * Links, in a conversation, to the fixing runs of the reviews started from it. Read when the conversation opens (only if a
 * review was started from it on this page) and again when a review or audit is started or stopped (refreshKey); never polled.
 */
export function ReviewFixLinks({ sessionId, refreshKey }: { sessionId: string | undefined; refreshKey: string | undefined }) {
  // The links belong to the conversation they were read for, so another conversation never shows them.
  const [found, setFound] = useState<{ sessionId: string; links: FixLink[] } | null>(null);
  const links = found && found.sessionId === sessionId ? found.links : [];
  useEffect(() => {
    if (!sessionId || !wasReviewed(sessionId)) return;
    let live = true;
    fetch('/api/code-space/board')
      .then((answer) => (answer.ok ? answer.json() : null) as Promise<{ reviews?: Array<{ id: string; title: string; sessionId?: string; state: string; fix?: { sessionId?: string; state: string } }> } | null>)
      .then((body) => {
        if (!live || !body?.reviews) return;
        setFound({ sessionId, links: body.reviews.filter((item) => item.sessionId === sessionId && item.fix?.sessionId).map((item) => ({ reviewId: item.id, title: item.title, sessionId: item.fix!.sessionId!, state: item.fix!.state })) });
      })
      .catch(() => undefined);
    return () => { live = false; };
  }, [sessionId, refreshKey]);
  if (!links.length) return null;
  return (
    <ul aria-label="Fix runs from this conversation" className="flex flex-shrink-0 flex-wrap gap-x-4 gap-y-1 border-t border-ink-700 bg-ink-900 px-3 py-2 text-[13px] text-ink-300">
      {links.map((link) => (
        <li key={link.reviewId}>
          Fix for {link.title}{link.state === 'working' ? ' is running' : ''}:{' '}
          <Link href={`/code?session=${encodeURIComponent(link.sessionId)}`} className="text-accent underline underline-offset-4">Open the run</Link>
        </li>
      ))}
    </ul>
  );
}
