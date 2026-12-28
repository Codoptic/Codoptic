'use client';

import { Gauge } from 'lucide-react';
import type { BudgetSettings, BudgetUse } from '@/lib/analytics/types';
import { Amount } from './Amount';
import { estimateWords, limitName, limitStatus, resetWords } from './figures';

/**
 * Limits on this Codoptic's own runs, with what is used of each and when it starts again. Only limits the person has set appear. Other
 * agents report their own limits in their own programs, so none is shown here.
 */
export function Limits({ settings, uses, now }: { settings: BudgetSettings | null; uses: BudgetUse[]; now: number }) {
  return (
    <section aria-labelledby="limits-title" className="flex flex-col gap-3 rounded-lg border border-ink-700 bg-ink-900 p-4">
      <div className="flex items-center gap-2">
        <Gauge size={18} strokeWidth={1.9} aria-hidden className="text-accent" />
        <h2 id="limits-title" className="text-base font-semibold text-ink-100">
          Limits
        </h2>
      </div>
      {!settings ? <p className="text-sm text-ink-300">Limits could not be read. The rest of the page still works.</p> : null}
      {settings && !settings.on ? <p className="text-sm text-ink-300">Limits are off. Nothing is counted against a limit until you turn them on under Settings, Budgets.</p> : null}
      {settings?.on && uses.length === 0 ? <p className="text-sm text-ink-300">No limits are set.</p> : null}
      {settings?.on && uses.length > 0 ? (
        <ul className="flex flex-col gap-3">
          {uses.map((use) => {
            const s = limitStatus(use.used, use.limit);
            const fill = Math.min(100, s.percent);
            const barTone = s.status === 'reached' ? 'bg-danger' : s.status === 'near' ? 'bg-warn' : 'bg-accent-cool';
            const name = limitName(use);
            const estimate = estimateWords(use.used, use.estimated);
            return (
              <li key={`${use.about}-${use.of}-${use.span}`} className="flex flex-col gap-1.5">
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                  <span className="text-sm font-medium text-ink-100">{name}</span>
                  <span className="text-sm font-semibold text-ink-100">{s.word}</span>
                </div>
                <div role="meter" aria-label={name} aria-valuemin={0} aria-valuemax={use.limit} aria-valuenow={Math.min(use.used, use.limit)} aria-valuetext={`${s.percent}% used${estimate ? `, ${estimate}` : ''}. ${s.word}. ${resetWords(use.resetsAt, now)}`} className="h-3 w-full overflow-hidden rounded-full bg-ink-800">
                  <div className={`h-full rounded-full ${barTone} transition-[width] duration-300 motion-reduce:transition-none`} style={{ width: `${fill}%` }} />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm text-ink-300">
                  <span className="flex flex-wrap items-center gap-x-1">
                    <Amount value={use.used} />
                    <span>of</span>
                    <Amount value={use.limit} unit="tokens" />
                    <span className="tabular-nums">({s.percent}%)</span>
                    {estimate ? <span className="text-warn">{estimate}</span> : null}
                  </span>
                  <span>{resetWords(use.resetsAt, now)}</span>
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
      <p className="text-[13px] leading-5 text-ink-400">Counts Codoptic&apos;s own runs. Another agent&apos;s limits are shown in that agent&apos;s own program.</p>
    </section>
  );
}
