'use client';

import { useMemo, useState, type KeyboardEvent } from 'react';
import { Play } from 'lucide-react';
import type { UsageReport } from '@/lib/analytics/types';
import { IconButton } from '@/components/ui';
import { formatInt, summaryLine } from './grid';
import type { AnalyticsTheme } from './themes';

export interface StageViewProps {
  report: UsageReport;
  theme: AnalyticsTheme;
  dark: boolean;
  phone: boolean;
  reduced: boolean;
  rangeWord: string;
}

/**
 * The big picture at the top of the page. The theme draws it; this frame adds the replay button, the arrow keys (so the day under the
 * picture can be read without a pointer) and a readout that always says what is picked, so no figure is only on hover.
 */
export function AnalyticsStage({ report, theme, dark, phone, reduced, rangeWord }: StageViewProps) {
  const [picked, setPicked] = useState<number | null>(null);
  const [replayToken, setReplayToken] = useState(0);
  const Stage = theme.Stage;
  const day = picked === null ? null : report.days[picked] ?? null;

  const moveBy = (step: number) => {
    if (report.days.length === 0) return;
    const start = picked ?? (step > 0 ? -1 : report.days.length);
    const next = Math.max(0, Math.min(report.days.length - 1, start + step));
    setPicked(next);
  };

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowRight') moveBy(1);
    else if (e.key === 'ArrowLeft') moveBy(-1);
    else if (e.key === 'Escape') setPicked(null);
    else return;
    e.preventDefault();
  };

  const topModel = useMemo(() => {
    if (!day) return null;
    const best = Object.entries(day.byModel).sort((a, b) => b[1] - a[1])[0];
    return best ? best[0] : null;
  }, [day]);

  return (
    <section aria-labelledby="analytics-stage-title" className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <h2 id="analytics-stage-title" className="text-base font-semibold text-ink-100">
          {theme.name}
        </h2>
        <IconButton icon={Play} label="Play again" tip="Play the picture again" onClick={() => setReplayToken((n) => n + 1)} />
      </div>
      <div onKeyDown={onKey} className="min-w-0 rounded-lg border border-ink-700 bg-ink-900 p-2">
        <Stage report={report} dark={dark} reduced={reduced} phone={phone} picked={picked} onPick={setPicked} replayToken={replayToken} />
      </div>
      <p className="text-sm text-ink-300" aria-live="polite">
        {summaryLine(report, rangeWord)}
      </p>
      <div className="min-h-[44px] rounded-md bg-ink-850 px-3 py-2 text-sm text-ink-200" role="status">
        {day ? (
          <span>
            <span className="font-semibold text-ink-100">{day.day}</span>: {formatInt(day.tokens)} tokens in {day.replies} {day.replies === 1 ? 'reply' : 'replies'}
            {topModel ? `, most on ${topModel}` : ''}{phone ? '.' : '. Arrow keys move between days, Escape clears.'}
          </span>
        ) : (
          <span className="text-ink-400">{phone ? 'Tap a day to read its figures.' : 'Hover a day, or use the arrow keys, to read its figures.'}</span>
        )}
      </div>
    </section>
  );
}
