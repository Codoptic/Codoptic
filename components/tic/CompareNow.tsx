'use client';

import { Play, Scale, Square } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui';
import type { AgentComparison } from '@/lib/tic/agents/agentView';
import type { Act } from './shared';

export const COMPARE_RUNS = 5;

const RUNNING: ReadonlySet<string> = new Set(['running', 'waiting']);
const HEADING: Record<string, string> = { done: 'Last comparison', stopped: 'Last comparison, stopped', failed: 'Last comparison, failed', lost: 'Last comparison, cut off' };

/** What is missing before Compare can run, in the same words the chat gives. Null when it can run. */
export function missingForCompare(examples: number, hasEarlier: boolean): string | null {
  if (examples === 0) return 'This agent has no examples yet, so there is nothing to compare on. Add one below first.';
  if (!hasEarlier) return 'There is no earlier version to compare with yet. Change the agent first, then compare.';
  return null;
}

/**
 * Compare on an agent's page: it starts the comparison itself, which runs in Jobs beside the chat. While it runs the page shows
 * its progress and Stop; when it is cut off or stopped it offers Continue; when it ends, its result stays here, as the chat has it.
 * The comparison is this agent's own, read from its own Tic's jobs, so it is right whichever Tic is open.
 */
export function CompareNow({ ticId, comparison, examples, hasEarlier, live, act }: {
  ticId: string;
  comparison: AgentComparison | null;
  examples: number;
  hasEarlier: boolean;
  live: boolean;
  act: Act;
}) {
  const [message, setMessage] = useState('');
  const [starting, setStarting] = useState(false);
  const [stopping, setStopping] = useState(false);
  const running = comparison !== null && RUNNING.has(comparison.state);
  const missing = missingForCompare(examples, hasEarlier);
  // A line about a press goes once the job's state has changed: the progress line or the result takes its place.
  const stateKey = `${comparison?.id ?? ''}|${comparison?.state ?? ''}`;
  const [seenKey, setSeenKey] = useState(stateKey);
  if (seenKey !== stateKey) {
    setSeenKey(stateKey);
    setMessage('');
    setStopping(false);
  }
  const start = async () => {
    setStarting(true);
    const reply = await act({ do: 'agent.compare', tic: ticId, runs: COMPARE_RUNS });
    setStarting(false);
    setMessage(reply.ok ? reply.text ?? 'Comparing.' : reply.error);
  };
  const stop = async () => {
    if (!comparison) return;
    setStopping(true);
    const reply = await act({ do: 'job.stop', tic: ticId, id: comparison.id });
    if (!reply.ok) {
      setStopping(false);
      setMessage(reply.error);
    }
  };
  const resume = async () => {
    if (!comparison) return;
    const reply = await act({ do: 'job.continue', tic: ticId, id: comparison.id });
    if (!reply.ok) setMessage(reply.error);
  };
  return (
    <section aria-labelledby="compare-now" className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 id="compare-now" className="text-[15px] font-semibold text-ink-100">Compare</h3>
        <Button icon={Scale} filled className="min-h-11" disabled={!live || running || starting || missing !== null} title={missing ?? `Runs each example on the earlier version and on this one, ${COMPARE_RUNS} times each. Nothing is sent or changed.`} onClick={() => void start()}>
          {starting ? 'Starting…' : 'Compare'}
        </Button>
        {running && <Button icon={Square} filled className="min-h-11" disabled={!live || stopping} title="Stops the comparison. The runs that finished are kept." onClick={() => void stop()}>Stop comparing</Button>}
        {!running && comparison?.canContinue && <Button icon={Play} filled className="min-h-11" disabled={!live} title="Runs only the runs that had not finished. The finished runs are kept." onClick={() => void resume()}>Continue</Button>}
      </div>
      <p className="text-[14px] leading-6 text-ink-300">Runs each example on the earlier version and on this one. Nothing is sent or changed.</p>
      {missing && <p className="text-[14px] leading-6 text-warn">{missing}</p>}
      <div role="status" aria-live="polite" className="space-y-2">
        {running && comparison && <p className="text-[14px] leading-6 text-ink-200">{stopping ? 'Stopping…' : `Comparing in Jobs: ${comparison.progress}`}</p>}
        {!running && message && <p className="text-[14px] leading-6 text-ink-200">{message}</p>}
        {!running && comparison?.summary && (
          <div className="space-y-1 rounded-xl border border-ink-600 p-3">
            <h4 className="text-[13px] font-semibold uppercase tracking-wide text-ink-300">{HEADING[comparison.state] ?? 'Last comparison'}</h4>
            <p className="whitespace-pre-line break-words text-[14px] leading-6 text-ink-200">{comparison.summary}</p>
          </div>
        )}
        {!running && !comparison?.summary && !message && <p className="text-[14px] leading-6 text-ink-300">No comparison yet.</p>}
      </div>
    </section>
  );
}
