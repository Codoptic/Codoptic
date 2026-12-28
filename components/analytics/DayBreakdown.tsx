'use client';

import type { ReactNode } from 'react';
import type { UsageDay, UsageReport } from '@/lib/analytics/types';
import { agentName, type AgentId } from '@/lib/agents/outside/types';
import { USAGE_KINDS } from '@/lib/analytics/types';
import { Amount } from './Amount';
import { estimateOf, KIND_LABEL, spendOf } from './figures';
import { shareRound } from './grid';

/** The day picked on the chart, in full: its tokens, its cache reads, and what made them, by kind, model and agent. */
export function DayBreakdown({ report, day }: { report: UsageReport; day: UsageDay | undefined }) {
  if (!day) return null;
  const spend = spendOf([day]);
  const estimate = estimateOf([day]);
  const kinds = USAGE_KINDS.map((k) => ({ name: KIND_LABEL[k], tokens: day.byKind[k] ?? 0 })).filter((k) => k.tokens > 0).sort((a, b) => b.tokens - a.tokens);
  const models = Object.entries(day.byModel).map(([model, tokens]) => ({ name: model, tokens })).sort((a, b) => b.tokens - a.tokens);
  const agents = Object.entries(day.byAgent).map(([agent, tokens]) => ({ name: agentName(agent as AgentId), tokens: tokens ?? 0 })).sort((a, b) => b.tokens - a.tokens);
  const title = new Intl.DateTimeFormat('en-AU', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${day.day}T00:00:00Z`));
  return (
    <section aria-labelledby="breakdown-title" className="flex flex-col gap-3 rounded-lg border border-ink-700 bg-ink-900 p-4">
      <div className="flex flex-col gap-1">
        <h3 id="breakdown-title" className="text-base font-semibold text-ink-100">
          {title}
        </h3>
        <p className="text-sm text-ink-300">
          {day.tokens === 0 ? 'Nothing used this day.' : `${day.replies} ${day.replies === 1 ? 'reply' : 'replies'}, ${day.toolCalls} tool ${day.toolCalls === 1 ? 'call' : 'calls'}, ${day.runs} ${day.runs === 1 ? 'run' : 'runs'}.`}
        </p>
      </div>
      {estimate ? <p className="text-[13px] text-warn">{estimate === 'estimated' ? 'Estimated' : 'Partly estimated'} from text: this day&apos;s tokens, input, output and the splits below.</p> : null}
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
        <Stat label={estimate ? `All tokens, ${estimate}` : 'All tokens'}><Amount value={spend.total} /></Stat>
        <Stat label="Cache reads"><Amount value={spend.cacheReads} /></Stat>
        <Stat label="Input"><Amount value={day.inputTokens} /></Stat>
        <Stat label="Output"><Amount value={day.outputTokens} /></Stat>
      </dl>
      {kinds.length > 0 ? <Rows title="By kind of use" rows={kinds} /> : null}
      {models.length > 0 ? <Rows title="By model" rows={models} /> : null}
      {agents.length > 0 ? <Rows title="By agent" rows={agents} /> : null}
      <p className="text-[13px] text-ink-400">Out of {report.days.length} days in this range. The table below has every figure.</p>
    </section>
  );
}

function Stat({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[13px] text-ink-300">{label}</dt>
      <dd className="text-lg">{children}</dd>
    </div>
  );
}

function Rows({ title, rows }: { title: string; rows: Array<{ name: string; tokens: number }> }) {
  const shares = shareRound(rows.map((r) => r.tokens));
  return (
    <div className="flex flex-col gap-1.5">
      <h4 className="text-sm font-medium text-ink-200">{title}</h4>
      <ul className="flex flex-col gap-1">
        {rows.map((row, i) => (
          <li key={row.name} className="grid grid-cols-[minmax(0,1fr)_auto_3rem] items-center gap-3 text-sm">
            <span className="truncate text-ink-200">{row.name}</span>
            <Amount value={row.tokens} />
            <span className="text-right tabular-nums text-ink-300">{shares[i] ?? 0}%</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
