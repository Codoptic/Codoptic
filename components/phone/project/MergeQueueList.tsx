'use client';

import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui';
import { ConflictSheet } from './ConflictSheet';
import type { QueueItem, QueueState } from '@/lib/code-space/runtime/mergeQueue';

/** The project's merge queue on the phone: what waits, what is held and why, and the actions a person needs. Shown only when it has copies. */
const WORD: Record<QueueItem['status'], string> = { waiting: 'Waiting', running: 'Merging now', merged: 'Merged', held: 'Held', skipped: 'Skipped' };
const base = (projectId: string) => `/api/phone/projects/${encodeURIComponent(projectId)}/queue`;

export function MergeQueueList({ projectId }: { projectId: string }) {
  const [queue, setQueue] = useState<QueueState | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [settling, setSettling] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  // The queue could not be read from the Mac: say so with Try again, rather than hiding the section.
  const [readFailed, setReadFailed] = useState(false);

  const apply = useCallback((reply: { queue?: QueueState; reason?: string; merged?: string[]; held?: string[]; ok?: boolean }, name: string) => {
    if (reply.queue) setQueue(reply.queue);
    if ((name === 'run' || name === 'all') && reply.ok) setNote(`${reply.merged?.length ?? 0} merged, ${reply.held?.length ?? 0} held.`);
    else setNote(reply.reason ?? null);
  }, []);

  // Reads the saved queue (and what is being checked) from the Mac.
  const reload = useCallback(() => {
    fetch(base(projectId), { cache: 'no-store' }).then(async (answer) => {
      const reply = (await answer.json()) as { ok?: boolean; queue?: QueueState };
      if (reply.queue) {
        setQueue(reply.queue);
        setReadFailed(false);
      } else if (!answer.ok || reply.ok === false) setReadFailed(true);
    }).catch(() => setReadFailed(true));
  }, [projectId]);

  const act = useCallback(async (name: string, body: Record<string, unknown>) => {
    setBusy(name);
    const answer = await fetch(base(projectId), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
    // A dropped connection does not say the change failed: a merge may still be running on the Mac.
    const mayStillRun = name === 'run' || name === 'all';
    const reply = answer
      ? await answer.json().catch(() => ({ ok: false, reason: 'Your Mac did not answer clearly.' }))
      : { ok: false, reason: mayStillRun ? 'No answer from your Mac. It may still be merging. Check the queue before you merge again.' : 'No answer from your Mac. Check the connection, then look at the queue.' };
    setBusy(null);
    apply(reply, name);
    if (!answer) reload();
  }, [projectId, apply, reload]);

  useEffect(() => { reload(); }, [reload]);
  // While a check runs, read again so the list shows it finish. Keyed on whether one runs, so each read does not start another.
  const running = queue?.items.some((item) => item.status === 'running') ?? false;
  useEffect(() => {
    if (!running) return undefined;
    const timer = window.setInterval(reload, 3000);
    return () => window.clearInterval(timer);
  }, [reload, running]);

  const items = queue?.items.filter((item) => item.status !== 'merged') ?? [];
  const SMALL = 'inline-flex min-h-11 items-center rounded-lg border border-ink-600 px-3 text-[14px] font-medium text-ink-100 active:bg-ink-800 disabled:opacity-50';
  const retry = readFailed ? (
    <div role="alert" className="mt-1 flex flex-wrap items-center gap-2 text-warn">
      <span>The queue could not be read.</span>
      <button type="button" className={SMALL} onClick={reload}>Try again</button>
    </div>
  ) : null;
  if (!queue || queue.items.length === 0) {
    if (!readFailed) return null;
    return <section aria-label="Merge queue" className="rounded-xl border border-ink-700 bg-ink-900 px-3 py-3 text-[14px] text-ink-200"><p className="font-semibold text-ink-100">Merge queue</p>{retry}</section>;
  }
  const waiting = items.filter((item) => item.status === 'waiting').length;

  return (
    <section aria-label="Merge queue" className="rounded-xl border border-ink-700 bg-ink-900 px-3 py-3 text-[14px] text-ink-200">
      <p className="font-semibold text-ink-100">Merge queue</p>
      {retry}
      {queue.paused && <p className="mt-1 text-ink-300">Paused. Nothing starts until you resume.</p>}
      {queue.waitingFor && <p className="mt-1 break-words text-warn">The queue waits. {queue.waitingFor} Commit or put them aside, then merge again.</p>}
      <ol className="mt-2 space-y-2">
        {items.map((item, index) => (
          <li key={item.id} className="min-w-0 rounded-lg border border-ink-800 bg-ink-950 px-3 py-2">
            <div className="flex min-w-0 items-center gap-2">
              <span className="w-5 shrink-0 text-right tabular-nums text-ink-400">{index + 1}</span>
              <span className="min-w-0 flex-1 truncate text-ink-100">{item.title}</span>
              <span className={`shrink-0 ${item.status === 'held' ? 'text-warn' : 'text-ink-400'}`}>{WORD[item.status]}</span>
            </div>
            {item.reason && <p className={`mt-1 break-words ${item.status === 'held' ? 'text-warn' : 'text-ink-400'}`}>{item.reason}</p>}
            <div className="mt-2 flex flex-wrap gap-2">
              {item.status === 'held' && item.hold === 'conflict' && <button type="button" className={SMALL} disabled={busy !== null} onClick={() => setSettling(item.sessionId)}>Settle the conflict</button>}
              {item.status === 'held' && item.hold === 'approval' && item.pending && <button type="button" className={SMALL} disabled={busy !== null} onClick={() => void act('approve', { action: 'approve', id: item.id, command: item.pending })}>{`Run ${item.pending.replace(/ #[0-9a-f]{12}$/, '')}`}</button>}
              {item.status === 'held' && item.hold === 'checks' && (confirming === item.id
                ? <><span className="text-warn">Merge although the checks fail?</span><button type="button" className={SMALL} disabled={busy !== null} onClick={() => { setConfirming(null); void act('merge_anyway', { action: 'merge_anyway', id: item.id }); }}>Yes, merge anyway</button></>
                : <button type="button" className={SMALL} disabled={busy !== null} onClick={() => setConfirming(item.id)}>Merge anyway</button>)}
              {item.status === 'held' && <button type="button" className={SMALL} disabled={busy !== null} onClick={() => void act('retry', { action: 'retry', id: item.id })}>Retry</button>}
              {item.status === 'held' && <button type="button" className={SMALL} disabled={busy !== null} onClick={() => void act('skip', { action: 'skip', id: item.id })}>Skip</button>}
              {item.status !== 'running' && <button type="button" className={SMALL} disabled={busy !== null} onClick={() => void act('remove', { action: 'remove', id: item.id })}>Remove</button>}
            </div>
          </li>
        ))}
      </ol>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <Button tone="go" filled className="min-h-11" disabled={busy !== null || queue.paused || waiting === 0} busy={busy === 'run'} onClick={() => void act('run', { action: 'run', mode: 'next' })}>Merge next</Button>
        <Button className="min-h-11" disabled={busy !== null || queue.paused || waiting === 0} busy={busy === 'all'} onClick={() => void act('all', { action: 'run', mode: 'all' })}>Merge all that pass</Button>
      </div>
      <button type="button" className={`${SMALL} mt-2 w-full justify-center`} disabled={busy !== null} onClick={() => void act('pause', { action: queue.paused ? 'resume' : 'pause' })}>{queue.paused ? 'Resume the queue' : 'Pause the queue'}</button>
      {running && <button type="button" className={`${SMALL} mt-2 w-full justify-center`} disabled={busy === 'stop'} onClick={() => void act('stop', { action: 'stop' })}>Stop the check</button>}
      {note && <p role="status" className="mt-2 break-words text-ink-200">{note}</p>}
      {settling && <ConflictSheet projectId={projectId} sessionId={settling} onClose={() => setSettling(null)} onDone={(said) => { setSettling(null); setNote(said); reload(); }} />}
    </section>
  );
}
