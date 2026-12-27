'use client';

import type { Allowance, AllowanceWindow } from '@/lib/agents/outside/types';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** The window closest to its limit: the one that will stop the program first. */
export function tightestWindow(allowance: Allowance): AllowanceWindow | undefined {
  return allowance.windows.reduce<AllowanceWindow | undefined>((best, item) => (!best || item.usedPercent > best.usedPercent ? item : best), undefined);
}

/** The plan and the limit closest to being reached, in one short line. A window that has started again since it was read says nothing. */
export function planWords(allowance: Allowance | undefined, now: number): string {
  if (!allowance) return '';
  const window = tightestWindow({ ...allowance, windows: allowance.windows.filter((item) => item.resetsAt === undefined || item.resetsAt > now) });
  return [allowance.plan ? `${allowance.plan} plan` : '', window ? `${window.name}: ${Math.round(window.usedPercent)}% used` : ''].filter(Boolean).join(' · ');
}

/** When it starts again, in words for the person. Nothing when the program did not say. */
export function resetWords(resetsAt: number | undefined, now: number): string | null {
  if (resetsAt === undefined) return null;
  const left = resetsAt - now;
  if (left <= 0) return 'Starts again now';
  if (left < DAY) {
    const hours = Math.floor(left / HOUR);
    const minutes = Math.floor((left % HOUR) / MINUTE);
    return hours ? `Resets in ${hours} h ${minutes} min` : `Resets in ${Math.max(1, minutes)} min`;
  }
  return `Resets ${new Date(resetsAt).toLocaleString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}`;
}

/** Says how old a reading is once it is older than an hour. Nothing for a fresh one. */
export function ageWords(readAt: number, now: number): string | null {
  const age = now - readAt;
  if (age < HOUR) return null;
  return `Read ${Math.floor(age / HOUR)} h ago`;
}

/** One window of a plan as a thin meter, with its percent and when it starts again. Colour never stands alone: the words say it too. */
export function WindowMeter({ window, now }: { window: AllowanceWindow; now: number }) {
  const percent = Math.min(100, Math.max(0, Math.round(window.usedPercent)));
  const bar = percent >= 100 ? 'bg-danger' : percent >= 80 ? 'bg-warn' : 'bg-accent-cool';
  const reset = resetWords(window.resetsAt, now);
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-[13px] leading-5">
        <span className="text-ink-200">{window.name}: {percent}% used</span>
        {reset ? <span className="text-ink-400">{reset}</span> : null}
      </div>
      <div role="meter" aria-label={`${window.name} used`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-valuetext={`${percent}% used`} className="h-1.5 overflow-hidden rounded-full bg-ink-800">
        <div className={`h-full rounded-full ${bar}`} style={{ width: `${percent}%` }} />
      </div>
    </div>
  );
}

/** Says how old the figures are, once they are older than an hour. */
export function AgeNote({ readAt, now }: { readAt: number; now: number }) {
  const words = ageWords(readAt, now);
  return words ? <p className="text-[13px] leading-5 text-ink-400">{words}</p> : null;
}
