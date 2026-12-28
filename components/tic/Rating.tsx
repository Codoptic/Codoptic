'use client';

import { Pencil, ThumbsDown, ThumbsUp } from 'lucide-react';
import { useId, useState } from 'react';
import { Button, IconButton } from '@/components/ui';
import { FEEDBACK_REASON_MAX, type Feedback } from '@/lib/tic/types';

export interface RatingProps {
  feedback?: Feedback;
  /** On a morning brief: a reason is passed to the next brief, and kept until the person clears it. */
  brief?: boolean;
  /** A tap on a pressed mark clears it (null). A bad mark may carry the person's reason. */
  onRate: (rating: 'good' | 'bad' | null, reason?: string) => void;
}

/**
 * Good and bad under one of Tic's replies. Bad is saved at once; then an optional short reason can be given. Kept on this
 * Mac beside the reply, and never sent to anyone else.
 */
export function Rating({ feedback, brief = false, onRate }: RatingProps) {
  const reasonId = useId();
  const [asking, setAsking] = useState(false);
  const [words, setWords] = useState(feedback?.reason ?? '');
  const good = feedback?.rating === 'good';
  const bad = feedback?.rating === 'bad';

  const markGood = () => {
    setAsking(false);
    onRate(good ? null : 'good');
  };

  const markBad = () => {
    if (bad) {
      setAsking(false);
      onRate(null);
      return;
    }
    setWords(feedback?.reason ?? '');
    setAsking(true);
    onRate('bad');
  };

  return (
    // No box of its own: the two buttons sit in the reply's row of actions, and the reason opens on a line below.
    <div className="contents">
      <div className="flex items-center">
        <IconButton icon={ThumbsUp} label="Good reply" tip={good ? 'Good reply. Tap to clear' : 'Good reply'} tone="good" pressed={good} className="!h-11 !w-11" onClick={markGood} />
        <IconButton icon={ThumbsDown} label="Bad reply" tip={bad ? 'Bad reply. Tap to clear' : 'Bad reply'} tone="stop" pressed={bad} className="!h-11 !w-11" onClick={markBad} />
        <span role="status" className="sr-only">{good ? 'Marked good' : bad ? 'Marked bad' : ''}</span>
      </div>
      {asking && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            setAsking(false);
            onRate('bad', words.trim() || undefined);
          }}
          className="mt-2 w-full basis-full space-y-2 rounded-2xl border border-ink-700 bg-ink-900 p-3"
        >
          <label htmlFor={reasonId} className="block text-[13px] leading-5 text-ink-300">{brief ? 'What was wrong? Optional. The next morning brief takes it into account. Kept on this Mac.' : 'What was wrong? Optional. Kept on this Mac.'}</label>
          <textarea
            id={reasonId}
            value={words}
            maxLength={FEEDBACK_REASON_MAX}
            rows={2}
            onChange={(event) => setWords(event.target.value)}
            className="block w-full resize-none rounded-xl border border-ink-600 bg-ink-950 px-3 py-2 text-[15px] leading-6 text-ink-100 focus:outline focus:outline-2 focus:outline-accent"
          />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" tone="good" filled className="min-h-11">Save</Button>
            <Button tone="plain" className="min-h-11" onClick={() => setAsking(false)}>Skip</Button>
          </div>
        </form>
      )}
      {!asking && bad && feedback?.reason && (
        <div className="mt-1 flex basis-full flex-wrap items-center gap-x-2 px-1">
          <p className="text-[13px] leading-5 text-ink-300">
            <span className="text-ink-400">Your reason: </span>
            {feedback.reason}
          </p>
          <IconButton icon={Pencil} tone="change" className="!h-11 !w-11" label="Change reason" tip="Change the reason" onClick={() => { setWords(feedback.reason ?? ''); setAsking(true); }} />
        </div>
      )}
    </div>
  );
}
