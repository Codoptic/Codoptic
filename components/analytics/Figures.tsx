'use client';

import type { UsageReport } from '@/lib/analytics/types';
import { formatInt } from './grid';

/** Small figures under the stage: today, the range, the streak and the busiest day. Each is a plain number with its label. */
export function Figures({ report, rangeWord }: { report: UsageReport; rangeWord: string }) {
  const today = report.days[report.days.length - 1];
  const t = report.totals;
  const tiles: Array<{ label: string; value: string; note?: string }> = [
    { label: 'Today', value: formatInt(today?.tokens ?? 0), note: today ? `${today.replies} ${today.replies === 1 ? 'reply' : 'replies'}` : undefined },
    { label: rangeWord.replace(/^the l/, 'L'), value: formatInt(t.tokens), note: `${t.activeDays} active ${t.activeDays === 1 ? 'day' : 'days'}` },
    { label: 'Streak', value: `${report.streak.current} ${report.streak.current === 1 ? 'day' : 'days'}`, note: `Longest ${report.streak.longest}` },
    { label: 'Busiest day', value: report.busiest ? formatInt(report.busiest.tokens) : 'None yet', note: report.busiest?.day },
  ];
  return (
    <dl className="grid grid-cols-2 gap-2 md:grid-cols-4">
      {tiles.map((tile) => (
        <div key={tile.label} className="rounded-lg border border-ink-700 bg-ink-900 px-3 py-2">
          <dt className="text-sm text-ink-300">{tile.label}</dt>
          <dd className="text-xl font-semibold tabular-nums text-ink-100">{tile.value}</dd>
          {tile.note ? <dd className="text-sm text-ink-400">{tile.note}</dd> : null}
        </div>
      ))}
    </dl>
  );
}
