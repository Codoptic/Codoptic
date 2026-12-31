'use client';

import type { ReactNode } from 'react';
import { CalendarCheck, CalendarDays, CalendarRange, Equal, Sun, TrendingDown, TrendingUp, Sparkles, Flame } from 'lucide-react';
import { agentName } from '@/lib/agents/outside/types';
import type { UsageReport } from '@/lib/analytics/types';
import { Amount } from './Amount';
import { dayWords } from './dates';
import { changeWords, estimateOf, spendOf, weekChange, type EstimateWords, type WeekChange } from './figures';
import { formatInt, formatShort } from './grid';

/**
 * The first thing on the page: today, this week (with the change in words), the last 30 days and the last 12 months. Each figure is short, and the exact
 * count is one tap away. Each figure is everything added up; the part that was
 * re-read from cache is shown under it.
 */
export function Answers({ report }: { report: UsageReport }) {
  const days = report.days;
  const today = days[days.length - 1];
  const todaySpend = spendOf(today ? [today] : []);
  const week = weekChange(days);
  const last30 = days.slice(-30);
  const month = spendOf(last30);
  const year = spendOf(days);
  // The change compares two weeks, so an estimate in either one is part of it.
  const changeEstimated = estimateOf(days.slice(-14)) ? ' (estimates included)' : '';
  const daysUsed = days.filter((day) => day.tokens > 0).length;
  const busiest = last30.reduce<(typeof days)[number] | undefined>((best, day) => (day.tokens > (best?.tokens ?? 0) ? day : best), undefined);
  const busiestEstimate = busiest ? estimateOf([busiest]) : '';
  return (
    <section aria-labelledby="answers-title" className="flex flex-col gap-2">
      <h2 id="answers-title" className="sr-only">
        The headline figures
      </h2>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <Card icon={Sun} label="Today" estimate={estimateOf(today ? [today] : [])} note={`${formatInt(todaySpend.replies)} ${todaySpend.replies === 1 ? 'reply' : 'replies'}`} cache={todaySpend.cacheReads}>
          <Amount value={todaySpend.total} unit="tokens" />
        </Card>
        <Card icon={CalendarDays} label="This week" estimate={estimateOf(days.slice(-7))} note={`${changeWords(week.change)}${changeEstimated}`} tone={week.change.kind} cache={week.thisWeek.cacheReads}>
          <Amount value={week.thisWeek.total} unit="tokens" />
        </Card>
        <Card icon={CalendarRange} label="Last 30 days" estimate={estimateOf(last30)} note={busiest ? `Busiest day ${dayWords(busiest.day, false)}: ${formatShort(busiest.tokens)} tokens${busiestEstimate ? ` (${busiestEstimate})` : ''}` : 'No busiest day yet'} cache={month.cacheReads}>
          <Amount value={month.total} unit="tokens" />
        </Card>
        <Card icon={CalendarCheck} label="Last 12 months" estimate={estimateOf(days)} note={`${formatInt(daysUsed)} ${daysUsed === 1 ? 'day' : 'days'} with use`} cache={year.cacheReads}>
          <Amount value={year.total} unit="tokens" />
        </Card>
      </div>
      <p className="text-[13px] leading-5 text-ink-300">
        {report.elsewhere ? `Includes ${list(report.elsewhere.agents.map(agentName))}, read from their own logs. ` : ''}
        Each total counts everything, including context re-read from cache, which is often most of it.
      </p>
    </section>
  );
}

const list = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

const TONE_ICON: Record<WeekChange['kind'], typeof Equal> = { more: TrendingUp, less: TrendingDown, same: Equal, new: Sparkles, none: Flame };

const ESTIMATE_LINE = { 'partly estimated': 'Partly estimated from text', estimated: 'Estimated from text' } as const;

function Card({ icon: Icon, label, estimate, note, tone, cache, children }: { icon: typeof Sun; label: string; estimate: EstimateWords; note: string; tone?: WeekChange['kind']; cache: number; children: ReactNode }) {
  const Trend = tone ? TONE_ICON[tone] : null;
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-lg border border-ink-700 bg-ink-900 p-4">
      <p className="flex items-center gap-2 text-sm font-medium text-ink-200">
        <Icon size={18} strokeWidth={1.9} aria-hidden className="text-accent" />
        {label}
      </p>
      <div className="text-2xl leading-8 tabular-nums">{children}</div>
      {estimate ? <p className="text-[13px] leading-5 text-warn">{ESTIMATE_LINE[estimate]}</p> : null}
      <p className="flex items-start gap-1.5 text-sm leading-5 text-ink-300">
        {Trend ? <Trend size={16} strokeWidth={2} aria-hidden className="mt-0.5 shrink-0" /> : null}
        <span>{note}</span>
      </p>
      {cache > 0 ? <p className="text-[13px] leading-5 text-ink-400">{formatShort(cache)} of it re-read from cache</p> : null}
    </div>
  );
}
