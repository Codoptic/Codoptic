'use client';

import { ArrowDown, ArrowUp, Pause, Play, RotateCw, SkipForward, Trash2, Workflow } from 'lucide-react';
import { useCallback, useEffect, useId, useState } from 'react';
import { Button, IconButton } from '@/components/ui';
import type { QueueItem, QueueState } from '@/lib/code-space/runtime/mergeQueue';

/** The project's merge queue: copies merged one at a time in this order, with each copy's checks, approvals and holds. */
type Progress = { title: string; command?: string } | null;
type Reply = { ok?: boolean; reason?: string; queue?: QueueState; progress?: Progress; waitingFor?: string; merged?: string[]; held?: string[] };

const WORD: Record<QueueItem['status'], string> = {
  waiting: 'Waiting',
  running: 'Checking now',
  merged: 'Merged',
  held: 'Held',
  skipped: 'Skipped',
};
/** Other parts of the app say the queue changed (a copy was added) by dispatching this event. */
export const MERGE_QUEUE_CHANGED = 'codoptic-merge-queue-changed';
/** The command as the person reads it: the approval also carries a fingerprint of the script, which is not shown. */
const shownOf = (key: string) => key.replace(/ #[0-9a-f]{12}$/, '');
const CHECK_NOTE = 'Each check stops after 5 minutes.';

async function ask(projectRoot: string, body: Record<string, unknown>): Promise<Reply> {
  const response = await fetch('/api/code-space/merge-queue', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ projectRoot, ...body }) });
  return (await response.json().catch(() => ({ ok: false, reason: 'The queue could not be read. Nothing was changed.' }))) as Reply;
}

export function MergeQueuePanel({ projectRoot }: { projectRoot: string }) {
  const me = useId();
  const [queue, setQueue] = useState<QueueState | null>(null);
  const [progress, setProgress] = useState<Progress>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  // Which run was asked for, until its answer comes back. Kept apart from `busy`: a run takes minutes, and pausing it, taking a
  // copy out or changing the order has to stay possible meanwhile.
  const [running, setRunning] = useState<'next' | 'all' | null>(null);
  // The queue could not be read from the Mac: the section says so, with Try again, rather than vanishing.
  const [readFailed, setReadFailed] = useState(false);

  const apply = useCallback((reply: Reply, name: string) => {
    if (reply.queue) {
      setQueue(reply.queue);
      setReadFailed(false);
    } else if (name === 'list' && reply.ok === false) setReadFailed(true);
    setProgress(reply.progress ?? null);
    if ((name === 'next' || name === 'all') && reply.ok) {
      const done = `${reply.merged?.length ?? 0} merged, ${reply.held?.length ?? 0} held.`;
      // The panel says above what the queue waits for: a count of nothing beside it would read as an answer.
      setNote(reply.waitingFor ? (reply.merged?.length ? done : 'Nothing was merged.') : done);
    } else if (reply.reason) setNote(reply.reason);
    else if (name !== 'list') setNote(null);
  }, []);

  const act = useCallback(async (name: string, body: Record<string, unknown>) => {
    const isRun = name === 'next' || name === 'all';
    if (isRun) setRunning(name);
    else if (name !== 'list') setBusy(name);
    // The queue can be on screen twice, once in each half of the split view. The other one reads it again, now and when this ends.
    const told = () => { if (name !== 'list') window.dispatchEvent(new CustomEvent(MERGE_QUEUE_CHANGED, { detail: me })); };
    const answer = ask(projectRoot, body);
    if (isRun) window.setTimeout(told, 300);
    // A dropped connection does not say the change failed: a merge may still be running on the Mac.
    const reply = await answer.catch(() => ({ ok: false, reason: isRun ? 'No answer from your Mac. It may still be merging. Check the queue before you merge again.' : 'No answer from your Mac. Check the connection, then look at the queue.' }) as Reply);
    if (isRun) setRunning(null);
    else if (name !== 'list') setBusy(null);
    apply(reply, name);
    told();
  }, [projectRoot, apply, me]);

  useEffect(() => {
    void act('list', { action: 'list' });
    // Not for a change this panel made itself: it has the answer already.
    const again = (event: Event) => { if ((event as CustomEvent).detail !== me) void act('list', { action: 'list' }); };
    window.addEventListener(MERGE_QUEUE_CHANGED, again);
    return () => window.removeEventListener(MERGE_QUEUE_CHANGED, again);
  }, [act, me]);

  // While a check runs, the panel reads the queue again so the running command and its end show.
  const checking = running !== null || Boolean(progress) || queue?.items.some((item) => item.status === 'running');
  useEffect(() => {
    if (!checking) return undefined;
    const timer = window.setInterval(() => void act('list', { action: 'list' }), 2000);
    return () => window.clearInterval(timer);
  }, [checking, act]);

  const TEXT = 'inline-flex min-h-9 items-center rounded-lg border border-ink-600 px-3 text-[13px] font-medium text-ink-100 hover:bg-ink-800 disabled:opacity-50';
  const retry = readFailed ? (
    <div role="alert" className="mt-2 flex flex-wrap items-center gap-2 text-warn">
      <span>The queue could not be read.</span>
      <button type="button" className={TEXT} onClick={() => void act('list', { action: 'list' })}>Try again</button>
    </div>
  ) : null;
  if (!queue || queue.items.length === 0) {
    if (!readFailed) return null;
    return <section aria-label="Merge queue" className="min-w-0 rounded-lg border border-ink-700 bg-ink-900 px-3 py-2.5 text-[13px] leading-5 text-ink-200"><p className="font-medium text-ink-100">Merge queue</p>{retry}</section>;
  }
  const items = queue.items.filter((item) => item.status !== 'merged');
  const merged = queue.items.filter((item) => item.status === 'merged');
  // A run started from another window or the phone counts too.
  const going = Boolean(checking);
  const waiting = items.filter((item) => item.status === 'waiting');

  return (
    <section aria-label="Merge queue" className="min-w-0 rounded-lg border border-ink-700 bg-ink-900 px-3 py-2.5 text-[13px] leading-5 text-ink-200">
      <div className="flex flex-wrap items-center gap-2">
        <Workflow size={16} aria-hidden className="shrink-0 text-accent-cool" />
        <p className="mr-auto font-medium text-ink-100">Merge queue</p>
        <Button icon={Play} tone="go" filled className="min-h-9" disabled={going || busy !== null || queue.paused || waiting.length === 0} busy={running === 'next'} onClick={() => void act('next', { action: 'run', mode: 'next' })}>Merge next</Button>
        <Button className="min-h-9" disabled={going || busy !== null || queue.paused || waiting.length === 0} busy={running === 'all'} onClick={() => void act('all', { action: 'run', mode: 'all' })}>Merge all that pass</Button>
        <IconButton icon={queue.paused ? Play : Pause} label={queue.paused ? 'Resume the queue' : 'Pause the queue'} tone="plain" disabled={busy !== null} onClick={() => void act('pause', { action: queue.paused ? 'resume' : 'pause' })} />
      </div>
      {progress && (
        <div role="status" className="mt-2 flex flex-wrap items-center gap-2 rounded-md border border-accent-cool/40 px-2.5 py-1.5 text-ink-100">
          <span className="min-w-0 flex-1 break-words">Checking {progress.title}{progress.command ? `: running ${progress.command}` : ''}. {CHECK_NOTE}</span>
          <button type="button" className={TEXT} onClick={() => void act('stop', { action: 'stop' })}>Stop</button>
        </div>
      )}
      {retry}
      {queue.paused && <p className="mt-1 text-ink-300">Paused. Nothing starts until you resume.</p>}
      {queue.waitingFor && <p role="status" className="mt-1 break-words text-warn">The queue waits. {queue.waitingFor} Commit or put them aside, then merge again.</p>}
      <ol className="mt-2 space-y-1.5">
        {items.map((item, index) => (
          <li key={item.id} className="min-w-0 rounded-md border border-ink-800 bg-ink-950 px-2.5 py-2">
            <div className="flex min-w-0 items-center gap-2">
              <span className="w-5 shrink-0 text-right tabular-nums text-ink-400">{index + 1}</span>
              <span className="min-w-0 flex-1 truncate text-ink-100" title={item.branch}>{item.title}</span>
              <span className={item.status === 'held' ? 'shrink-0 text-warn' : 'shrink-0 text-ink-400'}>{WORD[item.status]}</span>
              {item.status === 'waiting' && (
                <>
                  <IconButton icon={ArrowUp} label={`Move ${item.title} up`} tone="plain" size="sm" disabled={busy !== null || waiting.indexOf(item) <= 0} onClick={() => void act('reorder', { action: 'reorder', order: moved(waiting, item.id, -1) })} />
                  <IconButton icon={ArrowDown} label={`Move ${item.title} down`} tone="plain" size="sm" disabled={busy !== null || waiting.indexOf(item) === waiting.length - 1} onClick={() => void act('reorder', { action: 'reorder', order: moved(waiting, item.id, 1) })} />
                </>
              )}
              {item.status === 'held' && <IconButton icon={RotateCw} label="Retry this copy" tone="plain" size="sm" disabled={busy !== null} onClick={() => void act('retry', { action: 'retry', id: item.id })} />}
              {item.status === 'held' && <IconButton icon={SkipForward} label="Skip this copy" tone="plain" size="sm" disabled={busy !== null} onClick={() => void act('skip', { action: 'skip', id: item.id })} />}
              {item.status !== 'running' && <IconButton icon={Trash2} label="Remove from the queue" tone="stop" size="sm" disabled={busy !== null} onClick={() => void act('remove', { action: 'remove', id: item.id })} />}
            </div>
            {item.reason && <p className={`mt-1 break-words ${item.status === 'held' ? 'text-warn' : 'text-ink-400'}`}>{item.reason}</p>}
            {item.failure && item.failure.lines.length > 0 && (
              <pre className="mt-1.5 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-md bg-ink-950 p-2 font-mono text-[12px] leading-5 text-ink-200">{item.failure.lines.join('\n')}</pre>
            )}
            {item.hold === 'approval' && item.pending && (
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <button type="button" className={TEXT} disabled={busy !== null} onClick={() => void act('approve', { action: 'approve', id: item.id, command: item.pending })}>{`Run ${shownOf(item.pending)}`}</button>
                <span className="text-ink-400">Runs only this command, once.</span>
              </div>
            )}
            {item.status === 'held' && item.hold === 'checks' && (
              <div className="mt-2 flex flex-wrap gap-2">
                <button type="button" className={TEXT} disabled={busy !== null} onClick={() => void act('retry', { action: 'retry', id: item.id })}>Retry</button>
                {item.failure && <button type="button" className={TEXT} disabled={busy !== null} onClick={() => void act('agent', { action: 'agent', id: item.id })}>Let the agent fix it</button>}
                {confirming === item.id ? (
                  <>
                    <span className="text-warn">Merge it although its checks fail?</span>
                    <button type="button" className={`${TEXT} border-warn text-warn`} disabled={busy !== null} onClick={() => { setConfirming(null); void act('merge_anyway', { action: 'merge_anyway', id: item.id }); }}>Yes, merge anyway</button>
                    <button type="button" className={TEXT} onClick={() => setConfirming(null)}>Cancel</button>
                  </>
                ) : (
                  <button type="button" className={TEXT} disabled={busy !== null} onClick={() => setConfirming(item.id)}>Merge anyway</button>
                )}
              </div>
            )}
          </li>
        ))}
      </ol>
      {merged.length > 0 && <p className="mt-2 text-ink-400">{merged.length} merged in this queue: {merged.map((item) => item.title).join(', ')}.</p>}
      {note && <p role="status" className="mt-2 break-words text-ink-200">{note}</p>}
    </section>
  );
}

/** The waiting copies' ids with one moved by `by` places (-1 up, 1 down). A move past either end changes nothing. */
function moved(waiting: QueueItem[], id: string, by: -1 | 1): string[] {
  const ids = waiting.map((item) => item.id);
  const at = ids.indexOf(id);
  const to = at + by;
  if (at < 0 || to < 0 || to >= ids.length) return ids;
  [ids[at], ids[to]] = [ids[to]!, ids[at]!];
  return ids;
}
