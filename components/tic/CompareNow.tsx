'use client';

import { Scale, Square } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui';
import type { TicJobView } from '@/lib/tic/jobs';
import type { Act } from './shared';

export const COMPARE_RUNS = 5;

/** The job in Jobs that is this agent's comparison most recently started, or null when there is none. */
export function latestComparison(jobs: TicJobView[], agentName: string): TicJobView | null {
  const found = jobs.filter((job) => job.kind === 'compare' && job.name === `Compare ${agentName}`);
  return found.sort((a, b) => b.startedAt - a.startedAt)[0] ?? null;
}

const RUNNING: ReadonlySet<string> = new Set(['running', 'waiting']);
const HEADING: Record<string, string> = { done: 'Last comparison', stopped: 'Last comparison, stopped', failed: 'Last comparison, failed', lost: 'Last comparison, cut off' };

/**
 * Compare on an agent's page: it starts the comparison itself, which runs in Jobs beside the chat. While it runs the page shows
 * its progress and Stop; when it ends, its result stays here, as the chat has it.
 */
export function CompareNow({ ticId, agentName, jobs, live, act }: { ticId: string; agentName: string; jobs: TicJobView[]; live: boolean; act: Act }) {
  const [message, setMessage] = useState('');
  const [starting, setStarting] = useState(false);
  const current = latestComparison(jobs, agentName);
  const running = current !== null && RUNNING.has(current.state);
  const start = async () => {
    setStarting(true);
    const reply = await act({ do: 'agent.compare', tic: ticId, runs: COMPARE_RUNS });
    setStarting(false);
    setMessage(reply.ok ? reply.text ?? 'Comparing.' : reply.error);
  };
  const stop = async () => {
    if (!current) return;
    await act({ do: 'job.stop', tic: ticId, id: current.id });
    setMessage('Stopping. The runs that finished are kept.');
  };
  return (
    <section aria-labelledby="compare-now" className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 id="compare-now" className="text-[15px] font-semibold text-ink-100">Compare</h3>
        <Button icon={Scale} filled className="min-h-11" disabled={!live || running || starting} title={`Runs each example on the earlier version and on this one, ${COMPARE_RUNS} times each. Nothing is sent or changed.`} onClick={() => void start()}>
          {starting ? 'Starting…' : 'Compare'}
        </Button>
        {running && <Button icon={Square} filled className="min-h-11" disabled={!live} title="Stops the comparison. The runs that finished are kept." onClick={() => void stop()}>Stop comparing</Button>}
      </div>
      <p className="text-[14px] leading-6 text-ink-300">Runs each example on the earlier version and on this one. Nothing is sent or changed.</p>
      <div role="status" aria-live="polite" className="space-y-2">
        {running && current && <p className="text-[14px] leading-6 text-ink-200">Comparing in Jobs: {current.progress}</p>}
        {message && <p className="text-[14px] leading-6 text-ink-200">{message}</p>}
        {!running && current?.summary && (
          <div className="space-y-1 rounded-xl border border-ink-600 p-3">
            <h4 className="text-[13px] font-semibold uppercase tracking-wide text-ink-300">{HEADING[current.state] ?? 'Last comparison'}</h4>
            <p className="whitespace-pre-line break-words text-[14px] leading-6 text-ink-200">{current.summary}</p>
          </div>
        )}
        {!running && !current?.summary && !message && <p className="text-[14px] leading-6 text-ink-300">No comparison yet.</p>}
      </div>
    </section>
  );
}
