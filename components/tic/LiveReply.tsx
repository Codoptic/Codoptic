'use client';

import { Check, LoaderCircle, Square, TriangleAlert } from 'lucide-react';
import { Words } from '@/components/phone/parts';
import { Face, type FaceLook, type FaceState } from './Face';
import { toolWords, VIA_WORDS } from './labels';
import { groupLabel, groupSteps } from './stepGroups';
import type { LiveTurn } from './liveTypes';

export interface LiveReplyProps {
  name: string;
  live: LiveTurn;
  state: FaceState;
  colour: string;
  look: FaceLook;
}

/** How one step stands: running now, finished, failed, or stopped before it finished. */
export type StepStatus = 'running' | 'done' | 'failed' | 'stopped';

/** How a step's status reads after its name: "Searched email, done". */
export const STEP_WORDS: Record<StepStatus, string> = { running: 'in progress', done: 'done', failed: 'did not work', stopped: 'stopped' };

/** A step as the lists show it: the tool's name and its status. Never what the tool read or wrote. */
export interface StepView {
  id?: string;
  tool: string;
  status: StepStatus;
}

/** The status of a step that is still in a running reply. */
export const liveStatus = (step: { done: boolean; failed?: boolean }): StepStatus => (!step.done ? 'running' : step.failed ? 'failed' : 'done');

function StepIcon({ status }: { status: StepStatus }) {
  if (status === 'running') return <LoaderCircle size={16} aria-hidden className="shrink-0 text-accent motion-safe:animate-spin" />;
  if (status === 'failed') return <TriangleAlert size={16} aria-hidden className="shrink-0 text-danger" />;
  if (status === 'stopped') return <Square size={14} aria-hidden className="shrink-0 text-ink-400" />;
  return <Check size={16} aria-hidden className="shrink-0 text-accent-cool" />;
}

/** The steps of one run, in order. Steps of one kind in a row are one line with a count that opens to the steps. */
export function StepList({ steps, label }: { steps: StepView[]; label: string }) {
  const groups = groupSteps(steps);
  return (
    <ol aria-label={label} className="space-y-1.5">
      {groups.map((group, index) => (
        <li key={`${index}-${group.tool}`} className="text-[15px] leading-6 text-ink-300">
          {group.count === 1 ? (
            <div className="flex items-center gap-2">
              <StepIcon status={group.status} />
              <span className="min-w-0 flex-1 break-words">{groupLabel(group)}</span>
            </div>
          ) : (
            <details>
              <summary className="flex cursor-pointer items-center gap-2 rounded-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
                <StepIcon status={group.status} />
                <span className="min-w-0 flex-1 break-words">{groupLabel(group)}</span>
              </summary>
              <ol aria-label={`${toolWords(group.tool)} steps`} className="mt-1 space-y-1 pl-7 text-[13px] leading-5 text-ink-400">
                {group.steps.map((step, position) => (
                  <li key={step.id ?? position}>{STEP_WORDS[step.status]}</li>
                ))}
              </ol>
            </details>
          )}
        </li>
      ))}
    </ol>
  );
}

/**
 * The reply while Tic writes it. The words grow in place, the person who started the run is named, and the steps are
 * listed in plain words with whether each is running, done or failed. It is not a live region: the finished reply is
 * announced once, when it arrives.
 */
export function LiveReply({ name, live, state, colour, look }: LiveReplyProps) {
  const working = live.steps.some((step) => !step.done);
  const steps: StepView[] = live.steps.map((step) => ({ id: step.id, tool: step.tool, status: liveStatus(step) }));
  return (
    <section aria-label={`${name} is replying`} className="flex items-start gap-2">
      <span className="mt-1 shrink-0">
        <Face state={state} colour={colour} look={look} size={28} decorative />
      </span>
      <div className="min-w-0 max-w-[86%] flex-1 space-y-2">
        {/* While a step runs and nothing is said yet, the steps below say it all: an empty bubble says nothing. */}
        {(live.text || !working) && (
          <div className="break-words rounded-2xl rounded-bl-md border border-ink-700 bg-ink-900 px-4 py-2.5 text-[16px] leading-6 text-ink-100">
            {live.text ? <Words text={live.text} /> : <span className="text-ink-300">{live.waiting ?? `${name} is thinking.`}</span>}
            {live.text && <span aria-hidden className="ml-0.5 inline-block h-4 w-0.5 translate-y-[3px] bg-accent motion-safe:animate-pulse" />}
          </div>
        )}
        {(live.via || steps.length > 0) && (
          <div className="space-y-1.5 px-1">
            {live.via && <p className="text-[13px] leading-5 text-ink-400">{VIA_WORDS[live.via]}</p>}
            {steps.length > 0 && <StepList steps={steps} label="What Tic is doing" />}
          </div>
        )}
      </div>
    </section>
  );
}
