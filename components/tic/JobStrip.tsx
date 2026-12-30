'use client';

import { ChevronRight, LoaderCircle, Square } from 'lucide-react';
import { IconButton } from '@/components/ui';
import type { TicJobView } from '@/lib/tic/jobs';

/** The jobs still going: a goal first, for it is what the others serve, then the newest. One that waits for an answer is not working: its question is in the chat. */
export const goingJobs = (jobs: readonly TicJobView[]): TicJobView[] =>
  jobs.filter((job) => job.state === 'running').sort((a, b) => Number(b.kind === 'goal') - Number(a.kind === 'goal') || b.startedAt - a.startedAt);

/** What the header says while the chat is quiet and a job still runs. */
export const jobStatus = (going: readonly TicJobView[]): string =>
  going.length > 1 ? `${going.length} jobs running` : going[0]?.kind === 'goal' ? 'Working on your goal' : 'Working in the background';

/**
 * One line over the message box while a job runs between messages: how far it has got, Stop, and a press for its steps. Without
 * it the screen said "Ready" for minutes in the middle of a goal.
 */
export function JobStrip({ jobs, live, onOpen, onStop }: { jobs: readonly TicJobView[]; live: boolean; onOpen: () => void; onStop: (id: string) => void }) {
  const going = goingJobs(jobs);
  const job = going[0];
  if (!job) return null;
  return (
    <div className="mx-4 mb-2 flex shrink-0 items-center gap-1 rounded-xl border border-ink-700 bg-ink-900 pl-3">
      <button type="button" onClick={onOpen} aria-label={`${jobStatus(going)}: ${job.progress} Show the steps`} className="flex min-h-11 min-w-0 flex-1 items-center gap-2 text-left">
        <LoaderCircle size={16} aria-hidden className="shrink-0 text-accent motion-safe:animate-spin" />
        <span className="min-w-0 flex-1 truncate text-[15px] leading-6 text-ink-100">{going.length > 1 ? `${going.length} jobs · ` : ''}{job.progress}</span>
        <ChevronRight size={16} aria-hidden className="shrink-0 text-ink-400" />
      </button>
      {going.length === 1 && <IconButton icon={Square} label={`Stop: ${job.name}`} tip="Stop" tone="stop" className="!h-11 !w-11 shrink-0" disabled={!live} onClick={() => onStop(job.id)} />}
    </div>
  );
}
