'use client';

import Link from 'next/link';
import { Square } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, ErrorLine, field } from '@/components/ui';
import { fetchImproveView, sendImproveNote, stopImproveGoal, type ImproveViewWire } from '@/lib/code-space/client/improveRequests';
import { formatDuration } from '@/lib/code-space/runInfo';
import { ToolApprovalCard } from '@/components/code-space/ToolApprovalCard';
import type { ImproveRoundView, ImproveViewState } from '@/lib/improve/view';

const LIVE_GOAL = ['active', 'waiting', 'asleep'];
const TONE: Record<ImproveViewState, string> = {
  asking: 'text-warn',
  first_measure: 'text-accent',
  running: 'text-accent',
  waiting: 'text-warn',
  needs_you: 'text-warn',
  stopped: 'text-ink-200',
  met: 'text-accent-cool',
  no_gain: 'text-ink-200',
  round_limit: 'text-ink-200',
  out_of_time: 'text-ink-200',
  stuck: 'text-danger',
};
const MARK: Record<ImproveViewState, string> = {
  asking: '!',
  first_measure: '…',
  running: '…',
  waiting: '⏸',
  needs_you: '!',
  stopped: '■',
  met: '✓',
  no_gain: '■',
  round_limit: '■',
  out_of_time: '■',
  stuck: '!',
};

/** A number for the person: whole numbers as they are, others to two places at most. */
export const numberText = (value: number | undefined): string => (value === undefined ? '–' : Number.isInteger(value) ? String(value) : String(Math.round(value * 100) / 100));

/** The gain as words: "20 % better" or "3 % worse", or "no change yet" before a gain exists. */
export function gainText(gainPct: number | undefined): string {
  if (gainPct === undefined) return 'No gain yet';
  if (gainPct === 0) return 'No change yet';
  return gainPct > 0 ? `${gainPct} % better` : `${Math.abs(gainPct)} % worse`;
}

const clock = (at: number) => new Date(at).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' });

/**
 * The improve goal's view in the place a goal shows: the state in one line, the number at the start and now, the gain, a line of
 * rounds, a table of the rounds, the time used, Stop, and a note for the next round. It reads the route every few seconds while the
 * goal is live, and once more when it ends. Renders nothing for a session with no improve goal.
 */
export function ImproveGoal({ sessionId }: { sessionId: string }) {
  const [data, setData] = useState<{ status: string; condition: string; usedMs: number; maxMs: number; view: ImproveViewWire } | null>(null);
  const [checked, setChecked] = useState(false);
  const [note, setNote] = useState('');
  const [noteState, setNoteState] = useState<{ text: string; error?: boolean } | null>(null);
  const [stopping, setStopping] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const refresh = useCallback(async () => {
    const fetched = await fetchImproveView(sessionId);
    setChecked(true);
    if (!fetched) return setData(null);
    setData({ status: fetched.goal.status, condition: fetched.goal.condition, usedMs: fetched.goal.usedMs, maxMs: fetched.goal.maxMs, view: fetched.improve });
  }, [sessionId]);

  useEffect(() => {
    void refresh();
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [refresh]);

  const live = data ? LIVE_GOAL.includes(data.status) : false;
  useEffect(() => {
    if (!live) return;
    timer.current = setTimeout(() => void refresh(), 3_000);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [live, data, refresh]);

  if (!data) return null;
  const { view } = data;
  const tone = TONE[view.state];
  const runningRound = view.running ? `Round ${view.running.round}` : null;
  const stop = async () => {
    setStopping(true);
    await stopImproveGoal(sessionId);
    setStopping(false);
    await refresh();
  };
  const send = async () => {
    const text = note.trim();
    if (!text) return;
    const sent = await sendImproveNote(sessionId, text);
    if (sent.ok) {
      setNote('');
      setNoteState({ text: 'Sent. The agent hears it with its next round.' });
    } else setNoteState({ text: sent.error, error: true });
  };

  return (
    <section aria-label="Improve a number" className="rounded-lg border border-ink-600 bg-ink-900 p-3 text-[13px] leading-5 text-ink-100">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <p className="min-w-0 basis-full sm:flex-1 sm:basis-auto">
          <span className={`font-semibold ${tone}`}><span aria-hidden className="mr-1.5">{MARK[view.state]}</span>{view.label}</span>
          {runningRound ? <span className="text-ink-300"> · {runningRound}{view.running?.idea ? `: ${view.running.idea}` : ''}</span> : null}
          {view.state === 'waiting' && view.retryAt ? <span className="text-ink-300"> · Trying again at {clock(view.retryAt)}</span> : null}
        </p>
        <p className="mr-auto tabular-nums text-ink-300 sm:mr-0">{data.view.limitSet ? `Used ${formatDuration(data.usedMs)} of ${formatDuration(data.maxMs)}` : `Used ${formatDuration(data.usedMs)}`}</p>
        {live ? <Button tone="stop" icon={Square} busy={stopping} onClick={stop}>Stop</Button> : null}
      </div>
      <p className="mt-1 text-ink-300 break-words">{data.condition}</p>
      {view.note ? <p className="mt-1 break-words text-ink-300">{view.note}</p> : null}
      {view.asking ? <div className="mt-3"><ToolApprovalCard approvals={[view.asking]} onResolved={() => void refresh()} /></div> : null}

      <dl className="mt-3 grid grid-cols-3 gap-2 text-center">
        <div className="rounded-md bg-ink-950 p-2"><dt className="text-ink-300">At the start</dt><dd className="text-base font-semibold tabular-nums">{numberText(view.startNumber)}</dd>{view.startRuns ? <dd className="text-[12px] text-ink-300">median of {view.startRuns} {view.startRuns === 1 ? 'run' : 'runs'}</dd> : null}</div>
        <div className="rounded-md bg-ink-950 p-2"><dt className="text-ink-300">Now</dt><dd className="text-base font-semibold tabular-nums">{numberText(view.nowNumber)}</dd>{view.nowRuns ? <dd className="text-[12px] text-ink-300">median of {view.nowRuns} {view.nowRuns === 1 ? 'run' : 'runs'}</dd> : null}</div>
        <div className="rounded-md bg-ink-950 p-2"><dt className="text-ink-300">Gain</dt><dd className="font-semibold">{gainText(view.gainPct)}</dd></div>
      </dl>
      {view.target !== undefined ? <p className="mt-1 text-ink-300">Target {numberText(view.target)} {view.direction === 'lower' ? '(lower is better)' : '(higher is better)'}</p> : null}

      {view.rounds.length > 0 ? <RoundLine rounds={view.rounds} total={view.roundCount} kept={view.keptCount} /> : null}
      {view.rounds.length > 0 ? <RoundTable rounds={view.rounds} /> : null}

      {!live && view.kept.length > 0 ? (
        <div className="mt-3">
          <p className="font-semibold">What was kept</p>
          <ul className="mt-1 space-y-1">
            {view.kept.map((item) => (
              <li key={item.n} className="break-words"><span className="text-accent-cool">✓</span> {item.idea} <span className="text-ink-300">({gainText(item.gainPct)})</span></li>
            ))}
          </ul>
          {view.bestBranch ? <p className="mt-1 break-all text-ink-300">Branch: <code className="font-mono">{view.bestBranch}</code></p> : null}
        </div>
      ) : null}
      {!live && view.kept.length === 0 && checked ? <p className="mt-3 text-ink-300">Nothing was kept. Your project files were not changed.</p> : null}

      {live ? (
        <div className="mt-3 space-y-1.5">
          <label className="block text-ink-300" htmlFor={`note-${sessionId}`}>Note for the agent</label>
          <div className="flex gap-2">
            <textarea id={`note-${sessionId}`} rows={2} value={note} onChange={(event) => setNote(event.target.value)} className={`${field} min-h-[44px] py-2`} placeholder="For example: try caching the parsed file" />
            <Button tone="go" filled onClick={send} className={note.trim() ? '' : 'opacity-60'} aria-disabled={!note.trim()}>Send</Button>
          </div>
          {noteState ? <ErrorLine message={noteState.error ? noteState.text : null} /> : null}
          {noteState && !noteState.error ? <p role="status" className="text-ink-300">{noteState.text}</p> : null}
        </div>
      ) : null}
    </section>
  );
}

function RoundLine({ rounds, total, kept }: { rounds: ImproveRoundView[]; total: number; kept: number }) {
  return (
    <div className="mt-3">
      <p className="text-ink-300">{total} {total === 1 ? 'round' : 'rounds'} · {kept} kept</p>
      <ol className="mt-1 flex flex-wrap gap-1" aria-label="Rounds">
        {rounds.map((round) => (
          <li key={round.n} title={`Round ${round.n}: ${round.outcome}`} className={`grid h-6 min-w-6 place-items-center rounded px-1.5 text-[12px] font-semibold tabular-nums ${round.kept ? 'bg-accent-cool text-on-accent' : 'border border-ink-600 text-ink-300'}`}>
            <span className="sr-only">{`Round ${round.n}, ${round.outcome}. `}</span>
            {round.n}{round.kept ? ' ✓' : ''}
          </li>
        ))}
      </ol>
    </div>
  );
}

function RoundTable({ rounds }: { rounds: ImproveRoundView[] }) {
  return (
    <div className="mt-3">
      <table className="w-full border-collapse text-left">
        <caption className="sr-only">Rounds: the idea, the number, the gain and whether it was kept</caption>
        <thead className="sticky top-0 bg-ink-900 text-ink-300">
          <tr>
            <th scope="col" className="py-1 pr-2 font-medium">Round</th>
            <th scope="col" className="py-1 pr-2 font-medium">Idea</th>
            <th scope="col" className="py-1 pr-2 text-right font-medium">Number</th>
            <th scope="col" className="py-1 pr-2 text-right font-medium">Gain</th>
            <th scope="col" className="py-1 font-medium">Result</th>
          </tr>
        </thead>
        <tbody>
          {[...rounds].reverse().map((round) => (
            <tr key={round.n} className="border-t border-ink-700 align-top">
              <td className="py-1 pr-2 tabular-nums">{round.n}</td>
              <td className="py-1 pr-2 break-words">{round.runId ? <Link href={`/runs#run-${round.runId}`} className="underline underline-offset-4">{round.idea || 'an idea'}</Link> : round.idea || 'an idea'}</td>
              <td className="py-1 pr-2 text-right tabular-nums">{numberText(round.number)}{round.runs ? <span className="block text-[12px] text-ink-300">median of {round.runs}</span> : null}</td>
              <td className="whitespace-nowrap py-1 pr-2 text-right tabular-nums">{round.gainPct === undefined ? '–' : `${round.gainPct} %`}</td>
              <td className={`py-1 ${round.kept ? 'text-accent-cool' : 'text-ink-300'}`}>{round.outcome}{round.reason && !round.kept ? <span className="block text-ink-400" title={round.figures}>{round.reason}</span> : null}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
