'use client';

import type { UsageReport } from '@/lib/analytics/types';
import { USAGE_KINDS } from '@/lib/analytics/types';
import { formatInt } from './grid';

/**
 * The same numbers as the picture, in full: one row a day and a totals row. This is the source for exact figures, so it holds every day
 * in the range, empty ones included, and every kind of use that appears.
 */
export function AnalyticsTable({ report }: { report: UsageReport }) {
  const kinds = USAGE_KINDS.filter((k) => report.days.some((d) => (d.byKind[k] ?? 0) > 0));
  const showMoney = report.totals.usd > 0;
  const t = report.totals;
  return (
    <div className="overflow-x-auto rounded-lg border border-ink-700">
      <table className="w-full min-w-[640px] border-collapse text-sm tabular-nums">
        <caption className="px-3 py-2 text-left text-sm text-ink-300">Tokens by day. Every figure in the picture is here.</caption>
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
          {report.days.map((d) => (
            <tr key={d.day} className="border-b border-ink-800 text-ink-200">
              <th scope="row" className="px-3 py-1.5 text-left font-normal">
                {d.day}
              </th>
              <td className="px-3 py-1.5 text-right">{formatInt(d.tokens)}</td>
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
            <td className="px-3 py-2 text-right">{formatInt(t.tokens)}</td>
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
    </div>
  );
}
