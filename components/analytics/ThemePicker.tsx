'use client';

import { useState } from 'react';
import type { UsageReport } from '@/lib/analytics/types';
import { THEMES, type AnalyticsTheme } from './themes';

/**
 * The theme choice: each theme is a small live preview. It plays once when the pointer or focus is on it, and otherwise shows its finished
 * picture. Choosing one is kept in this browser (see AnalyticsView).
 */
export function ThemePicker({ report, dark, value, onChange }: { report: UsageReport; dark: boolean; value: string; onChange: (id: string) => void }) {
  return (
    <div role="radiogroup" aria-label="Picture style" className="flex gap-2 overflow-x-auto pb-1">
      {THEMES.map((theme) => (
        <PreviewButton key={theme.id} theme={theme} report={report} dark={dark} selected={theme.id === value} onChoose={() => onChange(theme.id)} />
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
      aria-label={`${theme.name}. ${theme.blurb}`}
      title={theme.blurb}
      onClick={onChoose}
      onPointerEnter={start}
      onPointerLeave={() => setPlaying(false)}
      onFocus={start}
      onBlur={() => setPlaying(false)}
      className={`ui-target flex w-[132px] shrink-0 flex-col gap-1 rounded-lg border p-1.5 text-left text-[13px] leading-[18px] transition-colors duration-150 ${selected ? 'border-accent bg-accent/15 text-accent' : 'border-ink-700 bg-ink-900 text-ink-300 hover:border-ink-600'}`}
    >
      <span inert className="pointer-events-none block w-full overflow-hidden rounded-md bg-ink-950">
        <span className="block max-h-[52px] overflow-hidden">
          <Stage report={report} dark={dark} reduced={!playing} phone preview picked={null} onPick={() => undefined} replayToken={token} />
        </span>
      </span>
      <span className="font-semibold">{theme.name}</span>
      {selected ? <span className="sr-only">Chosen</span> : null}
    </button>
  );
}
