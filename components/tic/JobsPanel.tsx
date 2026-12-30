'use client';

import { Button } from '@/components/ui';
import type { TicJobView } from '@/lib/tic/jobs';
import type { TicProfile } from '@/lib/tic/types';
import { Words } from '@/components/phone/parts';
import { EmptyNote, type Act } from './shared';

const STATE_WORDS: Record<TicJobView['state'], string> = {
  running: 'Running',
  waiting: 'Waiting',
  done: 'Done',
  failed: 'Failed',
  stopped: 'Stopped',
  lost: 'Stopped by a restart',
};

/** The jobs Tic runs or ran for this conversation: what it is doing now, its steps, its result, and Stop or Continue. */
export function JobsPanel({ tic, jobs, live, act }: { tic: TicProfile; jobs: TicJobView[]; live: boolean; act: Act }) {
  if (jobs.length === 0) {
    return <EmptyNote>No jobs yet. A longer piece of work, such as research or a browser task, shows here while it runs.</EmptyNote>;
  }
  const sorted = [...jobs].sort((a, b) => Number(b.state === 'running' || b.state === 'waiting') - Number(a.state === 'running' || a.state === 'waiting') || b.updatedAt - a.updatedAt);
  return (
    <ul aria-label="Jobs" className="divide-y divide-ink-700">
      {sorted.map((job) => {
        const going = job.state === 'running' || job.state === 'waiting';
        return (
          <li key={job.id} className="py-3">
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <p className="break-words text-base font-semibold leading-6 text-ink-100">{job.name}</p>
                <p className="text-[13px] leading-5 text-ink-400">{STATE_WORDS[job.state]}</p>
                {going && <div className="mt-1 text-sm leading-5 text-ink-200"><Words text={job.progress} /></div>}
                {job.state === 'lost' && job.safe === false && (
                  <p className="mt-1 break-words text-sm leading-5 text-warn">Tic restarted while this was running. What it changed is not known, so it has not run again. Tell me if you want it started again.</p>
                )}
                {job.state === 'lost' && job.safe !== false && (
                  <p className="mt-1 break-words text-sm leading-5 text-ink-200">Tic restarted while this was running. It had got as far as: {job.progress}</p>
                )}
                {!going && job.state !== 'lost' && job.summary && <div className="mt-1 text-sm leading-5 text-ink-200"><Words text={job.summary} /></div>}
                {job.trail.length > 0 && (
                  <ol aria-label={`Steps of ${job.name}`} className="mt-2 space-y-1 border-l border-ink-700 pl-3">
                    {job.trail.map((step, index) => (
                      <li key={`${step.at}-${index}`} className="break-words text-[13px] leading-5 text-ink-400">
                        {step.page}: {step.did}
                      </li>
                    ))}
                  </ol>
                )}
              </div>
              {going && (
                <Button className="!min-h-11 shrink-0" tone="stop" disabled={!live} onClick={() => void act({ do: 'job.stop', tic: tic.id, id: job.id })}>
                  Stop
                </Button>
              )}
              {job.canContinue && (
                <Button className="!min-h-11 shrink-0" disabled={!live} onClick={() => void act({ do: 'job.continue', tic: tic.id, id: job.id })}>
                  Continue
                </Button>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
