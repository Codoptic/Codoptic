'use client';

import { useMemo, useState, type KeyboardEvent } from 'react';
import type { UsageReport } from '@/lib/analytics/types';
import { THEMES, type AnalyticsTheme } from './themes';

/** Themes whose tile shows the latest weeks of use, not the whole range squeezed into a small space. */
const WINDOWED = new Set(['basic', 'snake', 'iso', 'garden']);
/** Eight weeks: enough for the calendar and the rows to read at tile size. */
const PREVIEW_DAYS = 56;

/** The latest eight weeks, ending at the last day with use (or at the range's end when nothing was used), for a tile. */
export function previewWindow(report: UsageReport): UsageReport {
  const days = report.days;
  let last = days.length - 1;
  while (last >= 0 && (days[last]?.tokens ?? 0) <= 0) last--;
  const end = last < 0 ? days.length : last + 1;
  return { ...report, days: days.slice(Math.max(0, end - PREVIEW_DAYS), end) };
}

/**
 * The theme choice: each theme is a small live preview. It plays once when the pointer or focus is on it, and otherwise shows its finished
 * picture. Choosing one is kept in this browser (see AnalyticsView).
 */
export function ThemePicker({ report, dark, value, onChange }: { report: UsageReport; dark: boolean; value: string; onChange: (id: string) => void }) {
  const windowed = useMemo(() => previewWindow(report), [report]);
  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const next = (THEMES.findIndex((theme) => theme.id === value) + step + THEMES.length) % THEMES.length;
    onChange(THEMES[next]!.id);
    event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]?.focus();
  };
  return (
    <div role="radiogroup" aria-label="Picture style" onKeyDown={move} className="flex gap-2 overflow-x-auto pb-1">
      {THEMES.map((theme) => (
        <PreviewButton key={theme.id} theme={theme} report={WINDOWED.has(theme.id) ? windowed : report} dark={dark} selected={theme.id === value} onChoose={() => onChange(theme.id)} />
      ))}
    </div>
  );
}

function PreviewButton({ theme, report, dark, selected, onChoose }: { theme: AnalyticsTheme; report: UsageReport; dark: boolean; selected: boolean; onChoose: () => void }) {
  const [playing, setPlaying] = useState(false);
  const [token, setToken] = useState(0);
  const Stage = theme.Stage;
  const start = () => {
    setPlaying(true);
    setToken((n) => n + 1);
  };
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      tabIndex={selected ? 0 : -1}
      aria-label={`${theme.name}. ${theme.blurb}`}
      title={theme.blurb}
      onClick={onChoose}
      onPointerEnter={start}
      onPointerLeave={() => setPlaying(false)}
      onFocus={start}
      onBlur={() => setPlaying(false)}
      className={`ui-target flex w-[160px] shrink-0 flex-col gap-1.5 rounded-lg border p-2 text-left text-sm leading-5 transition-colors duration-150 ${selected ? 'border-accent bg-accent/15 text-ink-100' : 'border-ink-700 bg-ink-900 text-ink-200 hover:border-ink-500'}`}
    >
      <span inert className="pointer-events-none block w-full overflow-hidden rounded-md bg-ink-950">
        <span className="block h-[96px] overflow-hidden">
          <Stage report={report} dark={dark} reduced={!playing} phone preview picked={null} onPick={() => undefined} replayToken={token} />
        </span>
      </span>
      <span className="font-semibold">{theme.name}</span>
      {selected ? <span className="sr-only">Chosen</span> : null}
    </button>
  );
}
