'use client';

import { EFFORT_LABELS } from '@/lib/agent/providers/effort';
import { useEffect, useId, useState } from 'react';
import { isLimited } from '@/lib/code-space/goalLimit';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { IconButton } from '@/components/ui';
import { AgentMark } from '@/components/agents/AgentMark';
import { MissionPanel } from './MissionPanel';
import { agentName, type OutsideAgentId } from '@/lib/agents/outside/types';
import {
  GOAL_STATUS_TEXT, formatDuration, formatTokens, shortModel,
  type RunInfo, type RunLane, type RunMark,
} from '@/lib/code-space/runInfo';

const LANES: Array<{ lane: RunLane; label: string; y: number; color: string }> = [
  { lane: 'plan', label: 'Plan', y: 10, color: 'rgb(var(--accent))' },
  { lane: 'edit', label: 'Edit', y: 30, color: 'rgb(var(--accent-warm))' },
  { lane: 'test', label: 'Test', y: 50, color: 'rgb(var(--accent-cool))' },
];
const WIDTH = 1000;
const HEIGHT = 60;
const MARK_COLOR: Record<RunMark['kind'], string> = { failed: 'rgb(var(--danger))', passed: 'rgb(var(--accent-cool))', model: 'rgb(var(--ink-100))', goal: 'rgb(var(--accent))' };

/** The current time, ticking once a second while the run is going. */
export function useNow(running: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  return now;
}

/** How long the run has been going, ticking. */
export function Elapsed({ since }: { since: number }) {
  const now = useNow(true);
  return <span className="tabular-nums text-ink-400">{formatDuration(Math.max(0, now - since))}</span>;
}

/** The run as a line over time, moving between planning, editing and testing. */
function RunLine({ info, end }: { info: RunInfo; end: number }) {
  const span = Math.max(1000, end - info.startedAt);
  const x = (at: number) => Math.min(WIDTH, Math.max(0, ((at - info.startedAt) / span) * WIDTH));
  const lane = (id: RunLane) => LANES.find((item) => item.lane === id)!;
  const held = info.stretches ?? [];
  const stretches = held.map((item, index) => ({ ...item, end: held[index + 1]?.start ?? end }));
  if (!stretches.length) return null;
  return (
    <div className="mt-2 flex gap-2">
      <div aria-hidden="true" className="flex h-[60px] shrink-0 flex-col justify-between py-0.5 text-[13px] leading-4 text-ink-400">
        {LANES.map((item) => <span key={item.lane}>{item.label}</span>)}
      </div>
      <div className="relative h-[60px] min-w-0 flex-1" aria-hidden="true">
        <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" className="absolute inset-0 h-full w-full" aria-hidden="true">
          {LANES.map((item) => <line key={item.lane} x1={0} x2={WIDTH} y1={item.y} y2={item.y} stroke="rgb(var(--ink-700))" strokeWidth={1} vectorEffect="non-scaling-stroke" />)}
          {stretches.map((item, index) => {
            const next = stretches[index + 1];
            const from = lane(item.lane);
            return (
              <g key={`${item.start}:${index}`} fill="none" strokeWidth={3} strokeLinecap="round">
                <line x1={x(item.start)} x2={x(item.end)} y1={from.y} y2={from.y} stroke={from.color} vectorEffect="non-scaling-stroke" />
                {next ? <line x1={x(item.end)} x2={x(item.end)} y1={from.y} y2={lane(next.lane).y} stroke="rgb(var(--ink-400))" strokeWidth={1} vectorEffect="non-scaling-stroke" /> : null}
              </g>
            );
          })}
        </svg>
        {(info.marks ?? []).map((item, index) => (
          <span
            key={`${item.at}:${index}`}
            title={item.text}
            className="absolute h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-ink-900"
            style={{ left: `${x(item.at) / (WIDTH / 100)}%`, top: lane(item.lane).y, background: MARK_COLOR[item.kind] }}
          />
        ))}
      </div>
    </div>
  );
}

/** The whole run in one thin bar: how much of it was planning, editing and testing, in order. */
function LaneBar({ info, end }: { info: RunInfo; end: number }) {
  const span = Math.max(1000, end - info.startedAt);
  const stretches = info.stretches ?? [];
  if (!stretches.length) return null;
  return (
    <div role="img" aria-label={describeLine(info, end)} className="mt-1.5 flex h-1 gap-px overflow-hidden rounded-full bg-ink-800">
      {stretches.map((item, index) => (
        <span key={`${item.start}:${index}`} style={{ width: `${(Math.max(0, (stretches[index + 1]?.start ?? end) - item.start) / span) * 100}%`, background: LANES.find((entry) => entry.lane === item.lane)!.color }} />
      ))}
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
  const stretches = info.stretches ?? [];
  stretches.forEach((item, index) => {
    totals[item.lane] += (stretches[index + 1]?.start ?? end) - item.start;
  });
  const failed = (info.marks ?? []).filter((item) => item.kind === 'failed').length;
  return `Planning ${formatDuration(totals.plan)}, editing ${formatDuration(totals.edit)}, testing ${formatDuration(totals.test)}${failed ? `, ${failed} failed check${failed === 1 ? '' : 's'}` : ''}.`;
}

/** What the run is doing in numbers, and its goal. Opens into the run as a line over time and a log of what went wrong and when. */
export function RunHeader({ info, running, onOpenFile }: { info: RunInfo; running: boolean; onOpenFile?: (path: string) => void }) {
  const agent = info.agent;
  const [open, setOpen] = useState(false);
  const logId = useId();
  const now = useNow(running);
  const stretches = info.stretches ?? [];
  const end = running ? Math.max(now, info.startedAt) : info.endedAt ?? stretches.at(-1)?.end ?? info.startedAt;
  const log = [
    ...(info.marks ?? []).map((item) => ({ at: item.at, text: item.text })),
    ...(info.problems ?? []).map((item) => ({
      at: item.at,
      text: `${shortModel(item.model)} on ${item.provider} ${item.outcome === 'stalled' ? 'did not answer' : 'failed'} after ${formatDuration(item.ms)}${item.status ? ` (HTTP ${item.status})` : ''}${item.reason ? `: ${item.reason}` : ''}`,
    })),
  ].sort((a, b) => b.at - a.at);

  const hasMore = log.length > 0 || stretches.length > 0;

  return (
    <section aria-label="Run" className="shrink-0 border-b border-ink-700 bg-ink-900 px-3 py-2.5 text-[13px] leading-5 text-ink-100">
      <div className="flex items-center gap-3">
        <p className="min-w-0 flex-1 tabular-nums">
          {agent ? (
            <>
              <span className="inline-flex items-center gap-1.5 align-middle"><AgentMark agent={agent} size={14} />{agentName(agent)}</span>
              <span className="text-ink-400"> · </span>
            </>
          ) : null}
          {formatDuration(end - info.startedAt)}
          <span className="text-ink-400"> · </span>
          <span title={`${(info.inputTokens ?? 0).toLocaleString()} read, ${(info.outputTokens ?? 0).toLocaleString()} written`}>{formatTokens((info.inputTokens ?? 0) + (info.outputTokens ?? 0))} tokens</span>
          {info.model ? (
            <>
              <span className="text-ink-400"> · </span>
              <span className="break-words" title={`${info.provider}: ${info.model}`}>{shortModel(info.model)}</span>
            </>
          ) : null}
          {info.effort ? (
            <>
              <span className="text-ink-400"> · </span>
              <span title="How hard the model thinks">effort {(info.effortLabel ?? EFFORT_LABELS[info.effort]).toLowerCase()}</span>
            </>
          ) : null}
          {timeSplit(info, end).map((part) => (
            <span key={part} className="text-ink-400"> · {part}</span>
          ))}
        </p>
        {hasMore && (
          <IconButton icon={open ? ChevronUp : ChevronDown} label={open ? 'Hide the run’s details' : log.length ? `Show the run’s details, ${log.length} notes` : 'Show the run’s details'} size="sm" side="bottom" aria-expanded={open} aria-controls={logId} onClick={() => setOpen((value) => !value)} />
        )}
      </div>

      {info.goal ? (
        <div className="mt-2">
          <p className="line-clamp-2 font-semibold" title={info.goal.condition}>{info.goal.condition}</p>
          <p className="text-ink-400">
            {GOAL_STATUS_TEXT[info.goal.status]}
            {info.goal.checkCount ? ` · checked ${info.goal.checkCount} time${info.goal.checkCount === 1 ? '' : 's'}` : ' · never checked'}
            {(info.goal.outageMs ?? 0) > 60_000 ? ` · waited ${Math.round((info.goal.outageMs ?? 0) / 60_000)} min for the model, not counted` : ''}
            {info.goal.status === 'active' && isLimited(info.goal.maxMs) ? ` · up to ${formatDuration(info.goal.maxMs)}` : ''}
          </p>
          {/* The mission's own line says what it does now. */}
          {(info.goal.note && !info.goal.mission) || (info.goal.lastCheck && !info.goal.lastCheck.met) ? (
            <p className="mt-0.5 line-clamp-3 text-ink-400">{(info.goal.mission ? undefined : info.goal.note) ?? `Still missing: ${info.goal.lastCheck!.reason}`}</p>
          ) : null}
          <div className="mt-2">
            <MissionPanel goal={info.goal} onOpenFile={onOpenFile} />
          </div>
        </div>
      ) : null}

      <LaneBar info={info} end={end} />
      {open && (
        <div id={logId}>
          <RunLine info={info} end={end} />
          {log.length > 0 && (
            <ol className="mt-2 max-h-48 space-y-1 overflow-y-auto pb-1">
              {log.map((item, index) => (
                <li key={`${item.at}:${index}`} className="flex gap-3">
                  <span className="w-14 shrink-0 tabular-nums text-ink-400">{formatDuration(item.at - info.startedAt)}</span>
                  <span className="min-w-0 break-words">{item.text}</span>
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
    </section>
  );
}
