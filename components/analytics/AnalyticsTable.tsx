'use client';

import { useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { IconButton } from '@/components/ui';
import type { UsageReport } from '@/lib/analytics/types';
import { USAGE_KINDS } from '@/lib/analytics/types';
import { formatInt } from './grid';

/** Days shown before "All days": a year of rows would push everything below it off the page. */
const RECENT = 14;

const Est = () => <span className="ml-1 text-[11px] font-normal text-warn">est.</span>;

/**
 * The same numbers as the picture, in full: one row a day, newest first, and a totals row. This is the source for exact figures, so it
 * holds every day in the range, empty ones included, and every kind of use that appears. A long range starts with the recent days.
 */
export function AnalyticsTable({ report }: { report: UsageReport }) {
  const kinds = USAGE_KINDS.filter((k) => report.days.some((d) => (d.byKind[k] ?? 0) > 0));
  const showMoney = report.totals.usd > 0;
  const t = report.totals;
  const [all, setAll] = useState(false);
  const newest = [...report.days].reverse();
  const long = newest.length > RECENT;
  const rows = all || !long ? newest : newest.slice(0, RECENT);
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[640px] border-collapse text-sm tabular-nums">
        <caption className="px-3 py-2 text-left text-sm text-ink-300">
          Tokens by day. Every figure in the picture is here.
          {t.estimatedTokens ? ' “est.” marks a day or total partly or wholly counted from text, its input and output included.' : ''}
        </caption>
        <thead>
          <tr className="border-b border-ink-700 text-left text-ink-300">
            <th scope="col" className="px-3 py-2 font-semibold">Day</th>
            <th scope="col" className="px-3 py-2 text-right font-semibold">Tokens</th>
            <th scope="col" className="px-3 py-2 text-right font-semibold">Input</th>
            <th scope="col" className="px-3 py-2 text-right font-semibold">Output</th>
            <th scope="col" className="px-3 py-2 text-right font-semibold">Cached</th>
            <th scope="col" className="px-3 py-2 text-right font-semibold">Replies</th>
            <th scope="col" className="px-3 py-2 text-right font-semibold">Tool calls</th>
            <th scope="col" className="px-3 py-2 text-right font-semibold">Runs</th>
            {kinds.map((k) => (
              <th key={k} scope="col" className="px-3 py-2 text-right font-semibold">
                {k}
              </th>
            ))}
            {showMoney ? (
              <th scope="col" className="px-3 py-2 text-right font-semibold">
                Cost (API keys)
              </th>
            ) : null}
          </tr>
        </thead>
        <tbody>
          {rows.map((d) => (
            <tr key={d.day} className="border-b border-ink-800 text-ink-200">
              <th scope="row" className="px-3 py-1.5 text-left font-normal">
                {d.day}
              </th>
              <td className="px-3 py-1.5 text-right">
                {formatInt(d.tokens)}
                {d.estimatedTokens ? <Est /> : null}
              </td>
              <td className="px-3 py-1.5 text-right">{formatInt(d.inputTokens)}</td>
              <td className="px-3 py-1.5 text-right">{formatInt(d.outputTokens)}</td>
              <td className="px-3 py-1.5 text-right">{formatInt(d.cachedTokens)}</td>
              <td className="px-3 py-1.5 text-right">{formatInt(d.replies)}</td>
              <td className="px-3 py-1.5 text-right">{formatInt(d.toolCalls)}</td>
              <td className="px-3 py-1.5 text-right">{formatInt(d.runs)}</td>
              {kinds.map((k) => (
                <td key={k} className="px-3 py-1.5 text-right">
                  {formatInt(d.byKind[k] ?? 0)}
                </td>
              ))}
              {showMoney ? <td className="px-3 py-1.5 text-right">${d.usd.toFixed(2)}</td> : null}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="font-semibold text-ink-100">
            <th scope="row" className="px-3 py-2 text-left">
              Total, {t.activeDays} active {t.activeDays === 1 ? 'day' : 'days'}
            </th>
            <td className="px-3 py-2 text-right">
              {formatInt(t.tokens)}
              {t.estimatedTokens ? <Est /> : null}
            </td>
            <td className="px-3 py-2 text-right">{formatInt(t.inputTokens)}</td>
            <td className="px-3 py-2 text-right">{formatInt(t.outputTokens)}</td>
            <td className="px-3 py-2 text-right">{formatInt(t.cachedTokens)}</td>
            <td className="px-3 py-2 text-right">{formatInt(t.replies)}</td>
            <td className="px-3 py-2 text-right">{formatInt(t.toolCalls)}</td>
            <td className="px-3 py-2 text-right">{formatInt(t.runs)}</td>
            {kinds.map((k) => (
              <td key={k} className="px-3 py-2 text-right">
                {formatInt(report.days.reduce((s, d) => s + (d.byKind[k] ?? 0), 0))}
              </td>
            ))}
            {showMoney ? <td className="px-3 py-2 text-right">${t.usd.toFixed(2)}</td> : null}
          </tr>
        </tfoot>
      </table>
      {long ? (
        <div className="px-3 py-2">
          <IconButton icon={all ? ChevronUp : ChevronDown} className="!h-11 !w-11" label={all ? `Last ${RECENT} days` : `All ${newest.length} days`} tip={all ? `Last ${RECENT} days` : `All ${newest.length} days`} aria-expanded={all} onClick={() => setAll(!all)} />
        </div>
      ) : null}
    </div>
  );
}
