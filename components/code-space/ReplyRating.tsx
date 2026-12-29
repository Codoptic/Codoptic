'use client';

import { Check, ThumbsDown, ThumbsUp } from 'lucide-react';
import React, { useId, useState } from 'react';
import { Button, IconButton } from '@/components/ui';
import { REPLY_REASON_MAX, type ReplyFeedback } from '@/lib/code-space/core';

export interface ReplyRatingProps {
  mark?: ReplyFeedback;
  /** A tap on a pressed mark clears it (null). A bad mark may carry the person's reason. */
  onRate: (rating: 'good' | 'bad' | null, reason?: string) => void;
  /** Offers a bad reason as a lesson for the project. Nothing is kept until the person approves it in Learning. */
  onKeep?: (reason: string) => Promise<string>;
  /** The reply's other buttons, on the same row. */
  children?: React.ReactNode;
}

/**
 * Good and bad under a finished reply, the same as Tic's. Bad is saved at once; a short reason can follow. The mark stays on
 * this Mac, beside the reply.
 */
export function ReplyRating({ mark, onRate, onKeep, children }: ReplyRatingProps) {
  const reasonId = useId();
  const [asking, setAsking] = useState(false);
  const [words, setWords] = useState(mark?.reason ?? '');
  const [kept, setKept] = useState<string | null>(null);
  const good = mark?.rating === 'good';
  const bad = mark?.rating === 'bad';

  const markBad = () => {
    setKept(null);
    if (bad) {
      setAsking(false);
      onRate(null);
      return;
    }
    setWords(mark?.reason ?? '');
    setAsking(true);
    onRate('bad');
  };

  return (
    <div className="mt-0.5 w-full">
      <div className="-ml-2 flex items-center">
        <IconButton icon={ThumbsUp} label="Good reply" tip={good ? 'Good reply. Tap to clear' : 'Good reply'} tone="good" pressed={good} size="sm" onClick={() => { setAsking(false); setKept(null); onRate(good ? null : 'good'); }} />
        <IconButton icon={ThumbsDown} label="Bad reply" tip={bad ? 'Bad reply. Tap to clear' : 'Bad reply'} tone="stop" pressed={bad} size="sm" onClick={markBad} />
        {children}
        <span role="status" className="sr-only">{good ? 'Marked good' : bad ? 'Marked bad' : ''}{kept ?? ''}</span>
      </div>
      {asking && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            setAsking(false);
            onRate('bad', words.trim() || undefined);
          }}
          className="mt-2 space-y-2 rounded-xl border border-ink-700 bg-ink-900 p-3"
        >
          <label htmlFor={reasonId} className="block text-[13px] leading-5 text-ink-300">What was wrong? Optional. Kept on this Mac.</label>
          <textarea id={reasonId} value={words} maxLength={REPLY_REASON_MAX} rows={2} onChange={(event) => setWords(event.target.value)} className="block w-full resize-none rounded-lg border border-ink-600 bg-ink-950 px-3 py-2 text-[14px] leading-6 text-ink-100 focus:outline focus:outline-2 focus:outline-accent" />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" tone="good" filled className="min-h-11">Save</Button>
            <Button tone="plain" className="min-h-11" onClick={() => setAsking(false)}>Skip</Button>
          </div>
        </form>
      )}
      {!asking && bad && mark?.reason && onKeep && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {kept ? (
            <p role="status" className="flex items-center gap-1 text-[13px] leading-5 text-ink-300"><Check size={14} aria-hidden />{kept}</p>
          ) : (
            <Button tone="go" className="min-h-11" onClick={() => void onKeep(mark.reason!).then(setKept)}>Keep this for the project</Button>
          )}
        </div>
      )}
    </div>
  );
}
