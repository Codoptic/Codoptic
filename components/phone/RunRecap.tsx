'use client';

import { CircleAlert, CircleCheck, CircleHelp, FileDiff, X } from 'lucide-react';
import { useState } from 'react';
import { IconButton } from '@/components/ui';
import { FILE_SHOWN, type RunRecap as Recap } from '@/lib/remote/runRecap';

/** The last time this phone had each run open with the page in view. Kept small: the newest runs only. */
const SEEN = 'codoptic:phone-run-seen';
const KEEP = 100;

export function seenUntil(runId: string): number {
  try {
    const map = JSON.parse(localStorage.getItem(SEEN) ?? '{}') as Record<string, unknown>;
    const at = map[runId];
    return typeof at === 'number' && Number.isFinite(at) ? at : 0;
  } catch {
    return 0;
  }
}

export function markSeen(runId: string, at: number): void {
  try {
    const map = JSON.parse(localStorage.getItem(SEEN) ?? '{}') as Record<string, number>;
    if (at <= (map[runId] ?? 0)) return;
    map[runId] = at;
    const kept = Object.entries(map).sort(([, a], [, b]) => b - a).slice(0, KEEP);
    localStorage.setItem(SEEN, JSON.stringify(Object.fromEntries(kept)));
  } catch {
    // Storage that is full or closed only means the next visit may show a card that was not needed.
  }
}

/** This phone treats the run as not looked at, so the list can mark it new again. */
export function markUnread(runId: string): void {
  try {
    const map = JSON.parse(localStorage.getItem(SEEN) ?? '{}') as Record<string, number>;
    delete map[runId];
    localStorage.setItem(SEEN, JSON.stringify(map));
  } catch {
    // Without storage the list cannot mark it either way.
  }
}

const CHECK = { good: { icon: CircleCheck, word: 'passed', text: 'text-accent-cool' }, bad: { icon: CircleAlert, word: 'failed', text: 'text-danger' }, plain: { icon: CircleHelp, word: 'skipped', text: 'text-ink-300' }, wait: { icon: CircleHelp, word: 'skipped', text: 'text-ink-300' } } as const;

/** What changed, the last check and what the run waits for, since the phone last had it open. */
export function RunRecapCard({ recap }: { recap: Recap }) {
  const [shown, setShown] = useState(true);
  if (!shown) return null;
  const shownFiles = recap.files.slice(0, FILE_SHOWN);
  const more = recap.files.length - shownFiles.length;
  const check = recap.check ? CHECK[recap.check.tone] : null;
  const CheckIcon = check?.icon;
  return (
    <section aria-labelledby="recap" className="mb-4 rounded-2xl border border-ink-600 bg-ink-900 p-3.5">
      <div className="mb-1 flex items-center justify-between gap-2">
        <h2 id="recap" className="text-[15px] font-semibold text-ink-100">Since you last looked</h2>
        <IconButton icon={X} label="Dismiss" tip="Dismiss" className="!h-11 !w-11" onClick={() => setShown(false)} />
      </div>
      <ul className="space-y-1.5 text-[15px] leading-[22px] text-ink-200">
        {recap.files.length > 0 && (
          <li className="flex items-start gap-2.5">
            <FileDiff size={18} aria-hidden className="mt-0.5 shrink-0 text-accent-warm" />
            <span className="min-w-0 flex-1 break-words">{recap.files.length} {recap.files.length === 1 ? 'file' : 'files'} changed: <span className="font-mono text-[13px]">{shownFiles.join(', ')}{more > 0 ? `, and ${more} more` : ''}</span></span>
          </li>
        )}
        {recap.check && check && CheckIcon && (
          <li className="flex items-start gap-2.5">
            <CheckIcon size={18} aria-hidden className={`mt-0.5 shrink-0 ${check.text}`} />
            <span className="min-w-0 flex-1 break-words">Last check {check.word}: <span className="font-mono text-[13px]">{recap.check.text}</span></span>
          </li>
        )}
        {recap.waits && (
          <li className="flex items-start gap-2.5">
            <CircleHelp size={18} aria-hidden className="mt-0.5 shrink-0 text-warn" />
            <span className="min-w-0 flex-1 break-words">Waiting for {recap.waits}.</span>
          </li>
        )}
      </ul>
    </section>
  );
}
