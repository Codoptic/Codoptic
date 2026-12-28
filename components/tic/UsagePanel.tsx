'use client';

import type { TicUsage } from '@/lib/tic/usage';
import { Heading } from './shared';

const number = (value: number): string => value.toLocaleString('en-AU');

/** Tic's tokens today against the daily limit, when it resets, and the last seven days by part of Tic. Shown the same on the Mac and the phone. */
export function UsagePanel({ usage }: { usage: TicUsage }) {
  const { reading, usedToday, limit, resetsAt, week, weekTotal } = usage;
  const resets = new Date(resetsAt).toLocaleString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  const today = reading.state === 'reached'
    ? `Limit reached: ${number(usedToday)} of ${number(limit ?? 0)} tokens. Tic has stopped until the count resets.`
    : limit === null
      ? `${number(usedToday)} tokens used today. No daily limit is set.`
      : `${number(usedToday)} of ${number(limit)} tokens used. ${number(reading.remaining ?? 0)} left.`;

  return (
    <div className="space-y-6">
      <section className="space-y-3" aria-labelledby="usage-today-heading">
        <Heading id="usage-today-heading">Today</Heading>
        <p role="status" className={`text-[15px] leading-6 ${reading.state === 'reached' ? 'text-danger' : 'text-ink-100'}`}>{today}</p>
        {limit !== null && (
          <div
            role="progressbar"
            aria-label="Daily token limit used"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={reading.percent ?? 0}
            aria-valuetext={`${reading.percent ?? 0} per cent of the daily limit used`}
            className="h-3 overflow-hidden rounded-full bg-ink-700"
          >
            <div className={`h-full rounded-full ${reading.state === 'reached' ? 'bg-danger' : reading.state === 'near' ? 'bg-accent-warm' : 'bg-accent'}`} style={{ width: `${reading.percent ?? 0}%` }} />
          </div>
        )}
        <p className="text-[13px] leading-5 text-ink-400">Counts start again at midnight: {resets}.</p>
      </section>

      <section className="space-y-3" aria-labelledby="usage-week-heading">
        <Heading id="usage-week-heading">Last 7 days</Heading>
        <table className="w-full text-left text-[15px] leading-6">
          <caption className="sr-only">Tokens used in the last 7 days, by part of Tic</caption>
          <thead>
            <tr className="border-b border-ink-700 text-[13px] text-ink-400">
              <th scope="col" className="py-2 font-medium">Part of Tic</th>
              <th scope="col" className="py-2 text-right font-medium">Tokens</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-ink-700">
            {week.map((line) => (
              <tr key={line.key}>
                <th scope="row" className="py-2 pr-3 font-normal text-ink-100">{line.label}</th>
                <td className="py-2 text-right tabular-nums text-ink-100">{number(line.tokens)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t border-ink-600">
              <th scope="row" className="py-2 font-semibold text-ink-100">Total</th>
              <td className="py-2 text-right font-semibold tabular-nums text-ink-100">{number(weekTotal)}</td>
            </tr>
          </tfoot>
        </table>
        <p className="text-[13px] leading-5 text-ink-400">Tokens only. No message text is kept.</p>
      </section>
    </div>
  );
}
