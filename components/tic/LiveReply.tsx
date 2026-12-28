'use client';

import { Check, LoaderCircle, TriangleAlert } from 'lucide-react';
import { Words } from '@/components/phone/parts';
import { Face, type FaceLook, type FaceState } from './Face';
import { toolWords } from './labels';
import type { LiveTurn } from './liveTypes';

export interface LiveReplyProps {
  name: string;
  live: LiveTurn;
  state: FaceState;
  colour: string;
  look: FaceLook;
}

/**
 * The reply while Tic writes it. The words grow in place and the steps are listed in plain words. It is not a live region:
 * the finished reply is announced once, when it arrives.
 */
export function LiveReply({ name, live, state, colour, look }: LiveReplyProps) {
  const working = live.steps.filter((step) => !step.done).length > 0;
  return (
    <section aria-label={`${name} is replying`} className="flex items-start gap-2">
      <span className="mt-1 shrink-0">
        <Face state={state} colour={colour} look={look} size={28} decorative />
      </span>
      <div className="min-w-0 max-w-[86%] flex-1 space-y-2">
        <div className="break-words rounded-2xl rounded-bl-md border border-ink-700 bg-ink-900 px-4 py-2.5 text-[16px] leading-6 text-ink-100">
          {live.text ? <Words text={live.text} /> : <span className="text-ink-300">{working ? '' : `${name} is thinking.`}</span>}
          {live.text && <span aria-hidden className="ml-0.5 inline-block h-4 w-0.5 translate-y-[3px] bg-accent motion-safe:animate-pulse" />}
        </div>
        {live.steps.length > 0 && (
          <ol aria-label="What Tic is doing" className="space-y-1.5 px-1">
            {live.steps.map((step) => (
              <li key={step.id} className="flex items-center gap-2 text-[15px] leading-6 text-ink-300">
                {!step.done ? (
                  <LoaderCircle size={16} aria-hidden className="shrink-0 text-accent motion-safe:animate-spin" />
                ) : step.failed ? (
                  <TriangleAlert size={16} aria-hidden className="shrink-0 text-danger" />
                ) : (
                  <Check size={16} aria-hidden className="shrink-0 text-accent-cool" />
                )}
                <span className="min-w-0 break-words">
                  {toolWords(step.tool)}
                  {!step.done ? ', in progress' : step.failed ? ', did not work' : ', done'}
                </span>
              </li>
            ))}
          </ol>
        )}
      </div>
    </section>
  );
}
