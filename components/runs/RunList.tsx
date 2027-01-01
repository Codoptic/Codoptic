'use client';

import Link from 'next/link';
import { useState } from 'react';
import { BellOff, ChevronDown, Square, Sunrise } from 'lucide-react';
import { whenIt } from '@/lib/code-space/wakeTime';
import { LoopJournal } from '@/components/code-space/LoopJournal';
import { Button, IconButton } from '@/components/ui';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { needsStopAsk } from '@/components/shared/stopRule';
import { approveCall, changeWake, refuseCall, stopRun, type BoardRun, type Outcome } from './runsApi';
import { StateLabel } from './RunState';
import { PAGE, ago, byConversation, clock, count, fileCount, groupByDay, isWorking, needsYou, pageGroups, shortModel, span } from './runsView';

export type Act = (key: string, action: () => Promise<Outcome<unknown>>, failed: string) => void;
export { isWorking, needsYou };

interface RowProps {
  run: BoardRun;
  now: number;
  busy: string | null;
  act: Act;
}

/** One run: the conversation's name and its state, the facts that explain it, and the decisions it is waiting for. The name opens the project in Code Space. */
function RunRow({ run, now, busy, act }: RowProps) {
  /** A grant that lasts the rest of the run asks first, as it does in Code Space. */
  const [grant, setGrant] = useState<{ id: string; site: boolean } | null>(null);
  /** A run that has worked for a while asks before it stops. */
  const [askStop, setAskStop] = useState(false);
  const elapsed = (run.endedAt ?? now) - run.startedAt;
  const name = run.name ?? run.title;
  // The request's first line is the second line only when it says something the name does not.
  const asked = run.title !== name ? run.title : null;
  const facts = [
    run.projectName,
    ago(run.startedAt, now),
    run.endedAt ? span(elapsed) : `${span(elapsed)} so far`,
    run.filesChanged ? fileCount(run.filesChanged) + ' changed' : '',
  ].filter(Boolean);
  const more = [
    run.model ? shortModel(run.model) : '',
    `started ${clock(run.startedAt)}`,
    run.turns ? `${run.turns} turns` : '',
    run.tokens ? `${count(run.tokens)} tokens` : '',
  ].filter(Boolean);
  const href = `/code?session=${encodeURIComponent(run.sessionId)}`;
  return (
    <li id={`run-${run.runId}`} className="scroll-mt-24 border-t border-ink-700 py-3">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          {/* The name and the state share one row: the state always sits in the same place, whatever the length of the name. */}
          <div className="flex min-w-0 items-center gap-3">
            <Link
              href={href}
              title={name}
              className="ui-row inline-block min-w-0 flex-1 truncate rounded py-1 text-sm leading-6 [@media(pointer:coarse)]:leading-9 text-ink-100 underline-offset-4 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
            >
              {name}
              <span className="sr-only"> in {run.projectName}</span>
            </Link>
            <span className="shrink-0">
              <StateLabel state={run.approvals.length ? 'waiting' : run.state === 'done' && run.needsLook ? 'look' : run.state} />
            </span>
          </div>
          {asked && <p className="truncate text-[13px] text-ink-300" title={asked}>{asked}</p>}
          <p className="mt-0.5 text-[13px] text-ink-400 tabular-nums">{facts.join(' · ')}</p>
          <details className="mt-0.5 text-[13px] text-ink-400">
            <summary className="ui-row inline-flex cursor-pointer items-center gap-1 rounded py-1 hover:text-ink-200">Details</summary>
            <p className="tabular-nums">{more.join(' · ')}</p>
          </details>
          {(run.wentOn || (run.note && !run.approvals.length)) && <p className="mt-1 whitespace-pre-wrap text-[13px] text-ink-300">{run.wentOn ? 'The conversation carried on in a later run.' : run.wake ? (run.wake.line ?? `Wakes ${whenIt(run.wake)}: ${run.wake.reason}`) : run.state === 'asleep' ? 'Its wait was called off.' : run.note}</p>}
          {run.wake && <LoopJournal sessionId={run.wake.sessionId} />}
        </div>
        {run.wake && (
          <span className="flex shrink-0 gap-1">
            <IconButton icon={Sunrise} label="Wake now" tone="go" disabled={busy === run.runId} onClick={() => act(run.runId, () => changeWake(run.wake!.sessionId, 'wake'), 'It could not be woken.')} />
            <IconButton icon={BellOff} label="Don’t wake it" tip="Call the wait off" tone="stop" disabled={busy === run.runId} onClick={() => act(run.runId, () => changeWake(run.wake!.sessionId, 'cancel'), 'The wait could not be called off.')} />
          </span>
        )}
        {run.live && (
          <IconButton
            icon={Square}
            label="Stop run"
            tip={`Stop this run (${name})`}
            tone="stop"
            disabled={busy === run.runId}
            onClick={() => (needsStopAsk(run.startedAt, now) ? setAskStop(true) : act(run.runId, () => stopRun(run.runId), 'The run could not be stopped.'))}
          />
        )}
      </div>
      <ConfirmDialog
        open={askStop}
        title="Stop this run?"
        message={`${name} has worked for ${span(elapsed)}. Edits already made stay. You can send a message later to carry on.`}
        confirmLabel="Stop the run"
        onCancel={() => setAskStop(false)}
        onConfirm={() => {
          setAskStop(false);
          act(run.runId, () => stopRun(run.runId), 'The run could not be stopped.');
        }}
      />
      <ConfirmDialog
        open={grant !== null}
        title={grant?.site ? 'Allow this site for this run?' : 'Allow this action for this run?'}
        message={grant?.site ? 'It clicks and types on this site without asking until the run ends. Sending, buying, deleting and posting still ask.' : 'This exact action runs without asking until the run ends.'}
        confirmLabel={grant?.site ? 'Allow the site' : 'Allow for this run'}
        tone="go"
        onCancel={() => setGrant(null)}
        onConfirm={() => {
          const id = grant!.id;
          setGrant(null);
          act(id, () => approveCall(id, 'session'), 'The approval did not go through.');
        }}
      />
      {run.approvals.map((approval) => (
        <div key={approval.id} className="mt-3 rounded-lg border border-warn/50 p-3">
          <p className="text-[13px] text-ink-200">
            {approval.tool === 'run_command' ? 'It wants to run a command:' : <>It wants to use <strong className="font-semibold text-ink-100">{approval.tool.replace(/_/g, ' ')}</strong>:</>}
          </p>
          <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-md bg-ink-950 p-2 font-mono text-[13px] text-ink-300">{approval.input}</pre>
          <div className="mt-3 flex flex-wrap gap-2">
            {!approval.atMac && (
              <Button tone="go" filled disabled={busy === approval.id} onClick={() => act(approval.id, () => approveCall(approval.id, 'once'), 'The approval did not go through.')}>
                Allow once
              </Button>
            )}
            {approval.forRun !== 'no' && (
              <Button disabled={busy === approval.id} onClick={() => setGrant({ id: approval.id, site: approval.forRun === 'site' })}>
                {approval.forRun === 'site' ? 'Allow this site for this run' : 'Allow for this run'}
              </Button>
            )}
            <Button tone="stop" disabled={busy === approval.id} onClick={() => act(approval.id, () => refuseCall(approval.id), 'The refusal did not go through.')}>
              Decline
            </Button>
          </div>
          {approval.atMac && <p className="mt-2 text-[13px] text-ink-400"><Link href={href} className="text-accent underline underline-offset-4">Open it in Code</Link> to set it up on this Mac.</p>}
          {approval.forRun !== 'no' && (
            <p className="mt-2 text-[13px] text-ink-400">
              {approval.forRun === 'site' ? 'For this run: it clicks and types on this site without asking. Sending, buying, deleting and posting still ask.' : 'For this run: this exact action, until the run ends.'}
            </p>
          )}
        </div>
      ))}
    </li>
  );
}

/** A heading that folds its list away, with the count so a folded section still says what is in it. */
export function SectionHead({ title, count: total, open, onToggle, id }: { title: string; count: number; open: boolean; onToggle?: () => void; id: string }) {
  const label = (
    <>
      <span className="text-sm font-semibold text-ink-100">{title}</span>
      <span className="rounded-full bg-ink-800 px-2 text-[13px] leading-5 tabular-nums text-ink-300">{total}</span>
    </>
  );
  if (!onToggle) return <h2 id={id} className="flex items-center gap-2">{label}</h2>;
  return (
    <h2 id={id} className="flex items-center">
      <button type="button" aria-expanded={open} onClick={onToggle} className="ui-target -ml-2 flex min-h-9 items-center gap-2 rounded-md px-2 hover:bg-ink-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
        <ChevronDown size={16} aria-hidden className={`text-ink-400 transition-transform duration-150 ${open ? '' : '-rotate-90'}`} />
        {label}
      </button>
    </h2>
  );
}

/** The newest run of a conversation, with its older runs folded under it. */
function ConversationRuns({ runs, now, busy, act }: { runs: BoardRun[]; now: number; busy: string | null; act: Act }) {
  const [head, ...older] = runs;
  if (!head) return null;
  return (
    <>
      <RunRow run={head} now={now} busy={busy} act={act} />
      {older.length > 0 && (
        <li className="pb-3 pl-6">
          <details>
            <summary className="ui-row inline-flex cursor-pointer items-center gap-1 rounded py-1 text-[13px] text-ink-300 hover:text-ink-100">
              {older.length} earlier {older.length === 1 ? 'run' : 'runs'} of this conversation
            </summary>
            <ul>
              {older.map((run) => (
                <RunRow key={run.runId} run={run} now={now} busy={busy} act={act} />
              ))}
            </ul>
          </details>
        </li>
      )}
    </>
  );
}

/** A short list that is always open: what needs you, or what is working now. */
export function RunGroup({ title, empty, runs, now, busy, act }: { title: string; empty?: string; runs: BoardRun[]; now: number; busy: string | null; act: Act }) {
  if (!runs.length && !empty) return null;
  const id = `runs-${title.replace(/\s+/g, '-').toLowerCase()}`;
  return (
    <section aria-labelledby={id} className="space-y-1">
      <SectionHead id={id} title={title} count={runs.length} open />
      {runs.length ? (
        <ul>
          {byConversation(runs).map((group) => (
            <ConversationRuns key={group[0]!.sessionId} runs={group} now={now} busy={busy} act={act} />
          ))}
        </ul>
      ) : (
        <p className="border-t border-ink-700 py-3 text-[13px] text-ink-400">{empty}</p>
      )}
    </section>
  );
}

/** Finished runs, grouped by day. Folds away, and shows PAGE at a time. */
export function FinishedRuns({ runs, now, busy, act }: { runs: BoardRun[]; now: number; busy: string | null; act: Act }) {
  const [open, setOpen] = useState(true);
  const [shown, setShown] = useState(PAGE);
  if (!runs.length) return null;
  const groups = pageGroups(groupByDay(runs, now), shown);
  const left = runs.length - shown;
  return (
    <section aria-labelledby="runs-finished" className="space-y-1">
      <SectionHead id="runs-finished" title="Finished" count={runs.length} open={open} onToggle={() => setOpen(!open)} />
      {open && (
        <>
          {groups.map((group) => (
            <div key={group.key} className="pt-2">
              <h3 className="text-[13px] font-medium text-ink-300">{group.label}</h3>
              <ul>
                {byConversation(group.runs).map((conversation) => (
                  <ConversationRuns key={conversation[0]!.sessionId} runs={conversation} now={now} busy={busy} act={act} />
                ))}
              </ul>
            </div>
          ))}
          {left > 0 && (
            <div className="border-t border-ink-700 pt-3">
              <IconButton icon={ChevronDown} label={`Show ${Math.min(PAGE, left)} more`} tip={`Show ${Math.min(PAGE, left)} more`} onClick={() => setShown(shown + PAGE)} />
            </div>
          )}
        </>
      )}
    </section>
  );
}
