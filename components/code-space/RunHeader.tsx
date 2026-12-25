'use client';

import { useEffect, useId, useState } from 'react';
import { ChevronDown, Square } from 'lucide-react';
import {
  GOAL_STATUS_TEXT, formatDuration, formatTokens, shortModel,
  type RunInfo, type RunLane, type RunMark,
} from '@/lib/code-space/runInfo';

const LANES: Array<{ lane: RunLane; label: string; y: number; color: string }> = [
  { lane: 'plan', label: 'Plan', y: 10, color: 'var(--rl-accent)' },
  { lane: 'edit', label: 'Edit', y: 30, color: 'var(--rl-edit)' },
  { lane: 'test', label: 'Test', y: 50, color: 'var(--rl-test)' },
];
const WIDTH = 1000;
const HEIGHT = 60;
const MARK_COLOR: Record<RunMark['kind'], string> = { failed: 'var(--rl-edit)', passed: 'var(--rl-test)', model: 'var(--rl-text)', goal: 'var(--rl-accent)' };

/** The current time, ticking once a second while the run is going. */
function useNow(running: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  return now;
}

/** The run as a line over time, moving between planning, editing and testing. */
function RunLine({ info, end }: { info: RunInfo; end: number }) {
  const span = Math.max(1000, end - info.startedAt);
  const x = (at: number) => Math.min(WIDTH, Math.max(0, ((at - info.startedAt) / span) * WIDTH));
  const lane = (id: RunLane) => LANES.find((item) => item.lane === id)!;
  const stretches = info.stretches.map((item, index) => ({ ...item, end: info.stretches[index + 1]?.start ?? end }));
  if (!stretches.length) return null;
  return (
    <div className="mt-2 flex gap-2">
      <div aria-hidden="true" className="flex h-[60px] shrink-0 flex-col justify-between py-0.5 text-[13px] leading-4 text-[var(--rl-muted)]">
        {LANES.map((item) => <span key={item.lane}>{item.label}</span>)}
      </div>
      <div className="relative h-[60px] min-w-0 flex-1" role="img" aria-label={describeLine(info, end)}>
        <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" className="absolute inset-0 h-full w-full" aria-hidden="true">
          {LANES.map((item) => <line key={item.lane} x1={0} x2={WIDTH} y1={item.y} y2={item.y} stroke="var(--rl-rule)" strokeWidth={1} vectorEffect="non-scaling-stroke" />)}
          {stretches.map((item, index) => {
            const next = stretches[index + 1];
            const from = lane(item.lane);
            return (
              <g key={`${item.start}:${index}`} fill="none" strokeWidth={3} strokeLinecap="round">
                <line x1={x(item.start)} x2={x(item.end)} y1={from.y} y2={from.y} stroke={from.color} vectorEffect="non-scaling-stroke" />
                {next ? <line x1={x(item.end)} x2={x(item.end)} y1={from.y} y2={lane(next.lane).y} stroke="var(--rl-muted)" strokeWidth={1} vectorEffect="non-scaling-stroke" /> : null}
              </g>
            );
          })}
        </svg>
        {info.marks.map((item, index) => (
          <span
            key={`${item.at}:${index}`}
            title={item.text}
            className="absolute h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[var(--rl-ground)]"
            style={{ left: `${x(item.at) / (WIDTH / 100)}%`, top: lane(item.lane).y, background: MARK_COLOR[item.kind] }}
          />
        ))}
      </div>
    </div>
  );
}

/** Where the time went, once there is enough of it to matter: the model's replies, and waiting for the person. */
function timeSplit(info: RunInfo, end: number): string[] {
  const waited = (info.waitedMs ?? 0) + (info.waiting ? Math.max(0, end - info.waiting.since) : 0);
  return [
    ...((info.modelMs ?? 0) >= 10_000 ? [`model replies ${formatDuration(info.modelMs!)}`] : []),
    ...(waited >= 10_000 ? [`waiting for you ${formatDuration(waited)}`] : []),
  ];
}

function describeLine(info: RunInfo, end: number): string {
  const totals: Record<RunLane, number> = { plan: 0, edit: 0, test: 0 };
  info.stretches.forEach((item, index) => {
    totals[item.lane] += (info.stretches[index + 1]?.start ?? end) - item.start;
  });
  const failed = info.marks.filter((item) => item.kind === 'failed').length;
  return `Planning ${formatDuration(totals.plan)}, editing ${formatDuration(totals.edit)}, testing ${formatDuration(totals.test)}${failed ? `, ${failed} failed check${failed === 1 ? '' : 's'}` : ''}.`;
}

/** What the run is doing in numbers, its goal, and Stop. Opens into a log of what went wrong and when. */
export function RunHeader({ info, running, onStop }: { info: RunInfo; running: boolean; onStop: () => void }) {
  const [open, setOpen] = useState(false);
  const logId = useId();
  const now = useNow(running);
  const end = running ? Math.max(now, info.startedAt) : info.endedAt ?? info.stretches.at(-1)?.end ?? info.startedAt;
  const log = [
    ...info.marks.map((item) => ({ at: item.at, text: item.text })),
    ...info.problems.map((item) => ({
      at: item.at,
      text: `${shortModel(item.model)} on ${item.provider} ${item.outcome === 'stalled' ? 'did not answer' : 'failed'} after ${formatDuration(item.ms)}${item.status ? ` (HTTP ${item.status})` : ''}${item.reason ? `: ${item.reason}` : ''}`,
    })),
  ].sort((a, b) => b.at - a.at);

  return (
    <section aria-label="Run" className="shrink-0 border-b border-[var(--rl-rule)] bg-[var(--rl-ground)] px-3 py-2.5 text-[13px] leading-5 text-[var(--rl-text)]">
      <div className="flex items-center gap-3">
        <p className="min-w-0 flex-1 tabular-nums">
          {formatDuration(end - info.startedAt)}
          <span className="text-[var(--rl-muted)]"> · </span>
          <span title={`${info.inputTokens.toLocaleString()} read, ${info.outputTokens.toLocaleString()} written`}>{formatTokens(info.inputTokens + info.outputTokens)} tokens</span>
          {info.model ? (
            <>
              <span className="text-[var(--rl-muted)]"> · </span>
              <span className="break-words" title={`${info.provider}: ${info.model}`}>{shortModel(info.model)}</span>
            </>
          ) : null}
          {timeSplit(info, end).map((part) => (
            <span key={part} className="text-[var(--rl-muted)]"> · {part}</span>
          ))}
        </p>
        {running ? (
          <button
            type="button"
            onClick={onStop}
            className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-md border border-[var(--rl-edit)] px-3 font-semibold text-[var(--rl-edit)] hover:bg-[var(--rl-edit)] hover:text-[var(--rl-ground)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rl-accent)]"
          >
            <Square size={12} fill="currentColor" aria-hidden="true" />
            Stop run
          </button>
        ) : null}
      </div>

      {info.goal ? (
        <div className="mt-2">
          <p className="line-clamp-2 font-semibold" title={info.goal.condition}>{info.goal.condition}</p>
          <p className="text-[var(--rl-muted)]">
            {GOAL_STATUS_TEXT[info.goal.status]}
            {info.goal.checkCount ? ` · checked ${info.goal.checkCount} time${info.goal.checkCount === 1 ? '' : 's'}` : ''}
            {info.goal.status === 'active' ? ` · up to ${formatDuration(info.goal.maxMs)}` : ''}
          </p>
          {info.goal.note || (info.goal.lastCheck && !info.goal.lastCheck.met) ? (
            <p className="mt-0.5 line-clamp-3 text-[var(--rl-muted)]">{info.goal.note ?? `Still missing: ${info.goal.lastCheck!.reason}`}</p>
          ) : null}
        </div>
      ) : null}

      <RunLine info={info} end={end} />

      {log.length ? (
        <>
          <button
            type="button"
            aria-expanded={open}
            aria-controls={logId}
            onClick={() => setOpen((value) => !value)}
            className="mt-1 inline-flex min-h-7 items-center gap-1 rounded text-[var(--rl-muted)] hover:text-[var(--rl-text)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--rl-accent)]"
          >
            <ChevronDown size={14} aria-hidden="true" className={`transition-transform motion-reduce:transition-none ${open ? '' : '-rotate-90'}`} />
            Run log ({log.length})
          </button>
          {open ? (
            <ol id={logId} className="max-h-48 space-y-1 overflow-y-auto pb-1">
              {log.map((item, index) => (
                <li key={`${item.at}:${index}`} className="flex gap-3">
                  <span className="w-14 shrink-0 tabular-nums text-[var(--rl-muted)]">{formatDuration(item.at - info.startedAt)}</span>
                  <span className="min-w-0 break-words">{item.text}</span>
                </li>
              ))}
            </ol>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
