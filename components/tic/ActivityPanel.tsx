'use client';

import type { RunRecord } from '@/lib/tic/live';
import type { Approval, AuditRow, Queued } from '@/lib/tic/types';
import { MarkdownRenderer } from '@/components/markdown/MarkdownRenderer';
import { attachedLabel } from './attachFormat';
import { ALLOWED_WORDS, clockOf, toolWords, VIA_WORDS, whenOf } from './labels';
import { EmptyNote } from './shared';
import { StepList } from './LiveReply';
import type { StepView } from './stepGroups';
import type { LiveTurn } from './liveTypes';

export interface ActivityPanelProps {
  rows: AuditRow[];
  now: number;
  /** The run going on now, with its steps as they change. Null when Tic is not busy. */
  live: LiveTurn | null;
  /** Messages waiting for the run to end, in the order they will run. */
  queued: Queued[];
  /** Requests waiting for the person's yes. They are answered in the conversation. */
  approvals: Approval[];
  /** Finished runs, newest first, with their steps by name and outcome. */
  recent: RunRecord[];
}

const OUTCOME_WORDS: Record<RunRecord['outcome'], string> = { done: 'Done', stopped: 'Stopped', redirected: 'Changed direction', failed: 'Failed' };

/**
 * What Tic is doing and did for the person. The top part is the run going now: who started it, each step, what waits for a
 * yes, and the messages queued behind it. Then the recent runs, with their steps by name only. Then what Tic changed, newest
 * first: the thing, when, to whom, and how it was allowed.
 */
export function ActivityPanel({ rows, now, live, queued = [], approvals = [], recent = [] }: ActivityPanelProps) {
  const nothingNow = !live && queued.length === 0 && approvals.length === 0;
  if (rows.length === 0 && nothingNow && recent.length === 0) {
    return <EmptyNote>Nothing yet. Tic lists here what it is doing, what it has done for you, and how you allowed it.</EmptyNote>;
  }
  const liveSteps: StepView[] = (live?.steps ?? []).map((step) => ({
    id: step.id, tool: step.tool, status: !step.done ? 'running' : step.failed ? 'failed' : 'done', note: step.note,
  }));
  return (
    <div className="space-y-6">
      {!nothingNow && (
        <section aria-label="Happening now" className="space-y-3">
          <h3 className="text-[13px] font-semibold uppercase tracking-wide text-ink-400">Now</h3>
          {live && (
            <div className="space-y-2 rounded-2xl border border-ink-700 bg-ink-900 p-3">
              <p className="text-base font-semibold leading-6 text-ink-100">{live.via ? VIA_WORDS[live.via] : 'Running'}</p>
              {liveSteps.length > 0 ? <StepList steps={liveSteps} label="Steps of the run now" /> : <p className="text-[15px] leading-6 text-ink-300">Thinking.</p>}
            </div>
          )}
          {approvals.length > 0 && (
            <div className="space-y-1">
              <p className="text-[13px] font-semibold leading-5 text-warn">Waiting for your yes. Answer it in the conversation.</p>
              <ul aria-label="Waiting for your yes" className="space-y-1">
                {approvals.map((item) => (
                  <li key={item.id} className="break-words text-[15px] leading-6 text-ink-100">
                    {toolWords(item.tool)}{item.target ? `: ${item.target}` : ''}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {queued.length > 0 && (
            <div className="space-y-1">
              <p className="text-[13px] font-semibold leading-5 text-ink-400">Waiting next</p>
              <ol aria-label="Queued messages" className="space-y-2">
                {queued.map((item, index) => (
                  <li key={item.id} className="space-y-0.5">
                    <p className="text-[13px] leading-5 text-ink-400">
                      {index === 0 && item.redirect ? 'Next, after the change of direction' : `In the queue, ${index + 1}`}
                      {` · ${VIA_WORDS[item.via]} · ${clockOf(item.at)}`}
                    </p>
                    <MarkdownRenderer markdown={attachedLabel(item.text)} className="text-ink-200" contentClassName="text-[15px] leading-6" asTyped />
                  </li>
                ))}
              </ol>
            </div>
          )}
        </section>
      )}

      {recent.length > 0 && (
        <section aria-label="Recent runs" className="space-y-3">
          <h3 className="text-[13px] font-semibold uppercase tracking-wide text-ink-400">Recent runs</h3>
          <ol className="divide-y divide-ink-700">
            {recent.map((run) => {
              const steps: StepView[] = run.steps.map((step) => ({ tool: step.tool, status: step.status }));
              return (
                <li key={run.id} className="space-y-1.5 py-3">
                  <p className="flex flex-wrap items-baseline justify-between gap-x-3 text-[13px] leading-5 text-ink-400">
                    <span>{VIA_WORDS[run.via]}</span>
                    <span>
                      <span className={run.outcome === 'failed' ? 'font-semibold text-danger' : 'font-medium text-ink-300'}>{OUTCOME_WORDS[run.outcome]}</span>
                      {` · ${whenOf(run.endedAt, now)}`}
                    </span>
                  </p>
                  {steps.length > 0 ? <StepList steps={steps} label={`Steps of the run from ${clockOf(run.startedAt)}`} /> : <p className="text-[13px] leading-5 text-ink-400">No steps.</p>}
                </li>
              );
            })}
          </ol>
        </section>
      )}

      {rows.length > 0 && (
        <section aria-label="What Tic changed" className="space-y-3">
          <h3 className="text-[13px] font-semibold uppercase tracking-wide text-ink-400">What Tic changed</h3>
          <ol aria-label="Activity" className="divide-y divide-ink-700">
            {rows.map((row, index) => {
              const to = row.target && (row.kind === 'send' || row.kind === 'share');
              // A failed step says so in words; a refused one already says Refused.
              // A row written before the step ran, with no closing row, is a start with no recorded end: not a failure.
              const started = row.pending === true;
              const failed = !row.ok && !started && row.by !== 'refused';
              return (
                <li key={`${row.at}-${row.tool}-${index}`} className="space-y-1 py-3">
                  <p className="flex flex-wrap items-baseline justify-between gap-x-3 text-[13px] leading-5 text-ink-400">
                    <time dateTime={new Date(row.at).toISOString()}>{whenOf(row.at, now)}</time>
                    <span className={row.by === 'refused' ? 'font-medium text-warn' : 'font-medium text-ink-300'}>{ALLOWED_WORDS[row.by]}</span>
                  </p>
                  <p className="break-words text-base leading-6 text-ink-100">{toolWords(row.tool)}</p>
                  {row.target && <p className="break-words text-[15px] leading-6 text-ink-300">{to ? `To ${row.target}` : row.target}</p>}
                  {failed && <p className="text-[13px] font-semibold leading-5 text-danger">Failed</p>}
                  {started && <p className="text-[13px] leading-5 text-ink-400">Started. No end was recorded.</p>}
                </li>
              );
            })}
          </ol>
        </section>
      )}
    </div>
  );
}
