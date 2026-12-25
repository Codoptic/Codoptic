'use client';

import Link from 'next/link';
import { codeSpaceSourceHref } from '@/lib/code-space/sourceLink';
import { approveCall, refuseCall, stopRun, type BoardRun, type Outcome } from './runsApi';
import { Button, State, count, span } from './ui';

export type Act = (key: string, action: () => Promise<Outcome<unknown>>, failed: string) => void;

export function needsYou(run: BoardRun): boolean {
  return run.approvals.length > 0 || run.state === 'waiting' || run.state === 'interrupted';
}

export function isWorking(run: BoardRun): boolean {
  return !needsYou(run) && (run.state === 'working' || run.state === 'queued' || run.state === 'blocked');
}

function RunRow({ run, now, busy, act }: { run: BoardRun; now: number; busy: string | null; act: Act }) {
  const elapsed = (run.endedAt ?? now) - run.startedAt;
  const facts = [run.projectName, run.model, span(elapsed), run.turns ? `${run.turns} turns` : '', run.tokens ? `${count(run.tokens)} tokens` : '', run.filesChanged ? `${run.filesChanged} ${run.filesChanged === 1 ? 'file' : 'files'} changed` : ''].filter(Boolean);
  return (
    <li className="border-t border-[var(--rl-rule)] py-3">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-80">
          <p className="truncate text-[14px] text-[var(--rl-text)]" title={run.title}>{run.title}</p>
          <p className="text-[13px] text-[var(--rl-muted)] [font-variant-numeric:tabular-nums]">{facts.join(' · ')}</p>
          {run.note && <p className="mt-1 whitespace-pre-wrap text-[13px] text-[var(--rl-text)]">{run.note}</p>}
        </div>
        <div className="flex items-center gap-3">
          <State state={run.approvals.length ? 'waiting' : run.state} />
          <Link href={codeSpaceSourceHref({ root: run.projectRoot, file: '', line: null })} className="inline-flex min-h-9 items-center rounded-md px-2 text-[13px] text-[var(--rl-accent)] underline-offset-4 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--rl-accent)]">
            Open project<span className="sr-only"> {run.projectName}</span>
          </Link>
          {run.live && (
            <Button onClick={() => act(run.runId, () => stopRun(run.runId), 'The run could not be stopped.')} disabled={busy === run.runId}>
              Stop
            </Button>
          )}
        </div>
      </div>
      {run.approvals.map((approval) => (
        <div key={approval.id} className="mt-3 rounded-md border border-[var(--rl-edit)] p-3">
          <p className="text-[13px] text-[var(--rl-text)]">
            It wants to use <strong>{approval.tool}</strong>:
          </p>
          <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-all font-mono text-[13px] text-[var(--rl-muted)]">{approval.input}</pre>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button primary disabled={busy === approval.id} onClick={() => act(approval.id, () => approveCall(approval.id, 'once'), 'The approval did not go through.')}>
              Approve once
            </Button>
            <Button disabled={busy === approval.id} onClick={() => act(approval.id, () => approveCall(approval.id, 'session'), 'The approval did not go through.')}>
              Approve for this run
            </Button>
            <Button disabled={busy === approval.id} onClick={() => act(approval.id, () => refuseCall(approval.id), 'The refusal did not go through.')}>
              Refuse
            </Button>
          </div>
        </div>
      ))}
    </li>
  );
}

export function RunGroup({ title, empty, runs, now, busy, act }: { title: string; empty?: string; runs: BoardRun[]; now: number; busy: string | null; act: Act }) {
  if (!runs.length && !empty) return null;
  return (
    <section aria-label={title}>
      <h2 className="mb-1 text-[15px] font-semibold text-[var(--rl-text)]">
        {title} <span className="font-normal text-[var(--rl-muted)]">{runs.length}</span>
      </h2>
      {runs.length ? (
        <ul>
          {runs.map((run) => (
            <RunRow key={run.runId} run={run} now={now} busy={busy} act={act} />
          ))}
        </ul>
      ) : (
        <p className="border-t border-[var(--rl-rule)] py-3 text-[13px] text-[var(--rl-muted)]">{empty}</p>
      )}
    </section>
  );
}
