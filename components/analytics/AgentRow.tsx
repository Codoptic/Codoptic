'use client';

import { Check } from 'lucide-react';
import type { UsageReport } from '@/lib/analytics/types';
import { agentName } from '@/lib/agents/outside/types';
import { estimateWords } from './figures';
import { formatShort } from './grid';
import { inkFor, modelHue } from './palette';

/** A short mark for an agent: its first letter, so every agent reads without a logo. */
export function agentMark(name: string): string {
  return name.trim().charAt(0).toUpperCase() || '?';
}

/** Share of the range's tokens, rounded; anything used but under half a per cent reads as "<1%". */
export function agentShare(tokens: number, total: number): string {
  if (total <= 0 || tokens <= 0) return '0%';
  const pct = (tokens / total) * 100;
  return pct < 1 ? '<1%' : `${Math.round(pct)}%`;
}

/**
 * Who used what: one button per agent in the range, largest first, with its mark, its share and its tokens. Tapping one filters the
 * page to it; tapping it again clears the filter. The pressed state is also a check mark, so it does not rely on colour.
 */
export function AgentRow({ report, value, dark, onChange }: { report: UsageReport; value: string; dark: boolean; onChange: (agent: string) => void }) {
  const agents = [...report.agents].filter((a) => a.tokens > 0).sort((a, b) => b.tokens - a.tokens);
  if (agents.length === 0) return null;
  const total = report.totals.tokens;
  const ink = inkFor(dark);
  return (
    <section aria-labelledby="who-used-what" className="flex flex-col gap-2">
      <h2 id="who-used-what" className="text-base font-semibold text-ink-100">
        Who used what
      </h2>
      <div className="flex flex-wrap gap-2">
        {agents.map((a, i) => {
          const name = agentName(a.agent);
          const on = value === a.agent;
          const share = agentShare(a.tokens, total);
          const estimate = estimateWords(a.tokens, a.estimatedTokens);
          const said = estimate ? `, ${estimate}` : '';
          return (
            <button
              key={a.agent}
              type="button"
              aria-pressed={on}
              aria-label={`${name}, ${share} of the tokens, ${formatShort(a.tokens)}${said}. ${on ? 'Showing only this agent: press to show all.' : 'Press to show only this agent.'}`}
              onClick={() => onChange(on ? '' : a.agent)}
              className={`ui-target flex min-w-0 items-center gap-2.5 rounded-lg border px-2.5 py-2 text-left transition-colors duration-150 ${on ? 'border-accent bg-accent/15' : 'border-ink-700 bg-ink-850 hover:bg-ink-800'}`}
            >
              <span aria-hidden className="grid h-8 w-8 shrink-0 place-items-center rounded-md text-sm font-semibold" style={{ background: modelHue(i, dark), color: ink.ground }}>
                {agentMark(name)}
              </span>
              <span className="flex min-w-0 flex-col">
                <span className="flex items-center gap-1.5 text-sm font-medium text-ink-100">
                  <span className="truncate">{name}</span>
                  {on ? <Check size={14} strokeWidth={2.4} aria-hidden className="shrink-0 text-accent" /> : null}
                </span>
                <span className="text-[13px] tabular-nums text-ink-300">
                  {share} · {formatShort(a.tokens)} tokens{said}
                </span>
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
