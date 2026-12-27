'use client';

import { CircleAlert, CircleCheck, CircleHelp, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { IconButton } from '@/components/ui';
import type { FeedTone, RecapLine } from '@/lib/remote/types';

/** When this phone last looked. Set once the page has asked what happened since, so the same news is not shown twice. */
const SEEN = 'codoptic:phone-seen';

const TONE: Record<FeedTone, { icon: typeof CircleCheck; text: string }> = {
  good: { icon: CircleCheck, text: 'text-accent-cool' },
  bad: { icon: CircleAlert, text: 'text-danger' },
  wait: { icon: CircleHelp, text: 'text-warn' },
  plain: { icon: CircleCheck, text: 'text-ink-300' },
};

/** What finished, failed or needs an answer since the phone last looked. Asked once when the page opens. */
export function useAway(): { lines: RecapLine[]; dismiss: () => void } {
  const [lines, setLines] = useState<RecapLine[]>([]);
  useEffect(() => {
    const since = Number(localStorage.getItem(SEEN));
    const asked = Date.now();
    // The first time on this phone there is nothing to catch up on.
    if (!since) return void localStorage.setItem(SEEN, String(asked));
    // Marked seen only once the news has arrived, and from the moment it was asked for, so nothing between is missed.
    fetch(`/api/phone/recap?since=${since}`)
      .then((answer) => (answer.ok ? answer.json() : Promise.reject(new Error('The news did not arrive.'))))
      .then((value: { lines?: RecapLine[] }) => {
        setLines(value.lines ?? []);
        localStorage.setItem(SEEN, String(asked));
      }, () => undefined);
  }, []);
  return { lines, dismiss: () => setLines([]) };
}

export function Away({ lines, onDismiss, onRun }: { lines: RecapLine[]; onDismiss: () => void; onRun: (runId: string) => void }) {
  if (!lines.length) return null;
  return (
    <section aria-labelledby="away" className="mb-6 rounded-2xl border border-ink-600 bg-ink-900 p-4">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 id="away" className="text-base font-semibold text-ink-100">While you were away</h2>
        <IconButton icon={X} label="Dismiss" tip="Dismiss" className="!h-11 !w-11" onClick={onDismiss} />
      </div>
      <ul className="divide-y divide-ink-700">
        {lines.map((line, index) => {
          const { icon: Icon, text } = TONE[line.tone];
          return (
            <li key={`${line.runId}:${index}`}>
              <button type="button" onClick={() => onRun(line.runId)} className="flex min-h-11 w-full items-start gap-2.5 py-2 text-left">
                <Icon size={18} aria-hidden className={`mt-0.5 shrink-0 ${text}`} />
                <span className="min-w-0 flex-1 break-words text-[15px] leading-[22px] text-ink-200">{line.text}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
