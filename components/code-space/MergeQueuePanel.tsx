'use client';

import { ArrowDown, ArrowUp, Pause, Play, RotateCw, SkipForward, Trash2, Workflow } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Button, IconButton } from '@/components/ui';
import type { QueueItem, QueueState } from '@/lib/code-space/runtime/mergeQueue';

/** The project's merge queue: copies merged one at a time in this order. Shown only when there is something in it. */
type Reply = { ok?: boolean; reason?: string; queue?: QueueState; waitingFor?: string; merged?: string[]; held?: string[] };

const WORD: Record<QueueItem['status'], string> = {
  waiting: 'Waiting',
  running: 'Merging now',
  merged: 'Merged',
  held: 'Held',
  skipped: 'Skipped',
};

async function ask(projectRoot: string, body: Record<string, unknown>): Promise<Reply> {
  const response = await fetch('/api/code-space/merge-queue', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ projectRoot, ...body }) });
  return (await response.json().catch(() => ({ ok: false, reason: 'The queue could not be read. Nothing was changed.' }))) as Reply;
}

/** Other parts of the app say the queue changed (a copy was added) by dispatching this event. */
export const MERGE_QUEUE_CHANGED = 'codoptic-merge-queue-changed';

export function MergeQueuePanel({ projectRoot }: { projectRoot: string }) {
  const [queue, setQueue] = useState<QueueState | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const apply = useCallback((reply: Reply) => {
    if (reply.queue) setQueue(reply.queue);
    if (reply.reason) setNote(reply.reason);
    else if (reply.waitingFor) setNote(`The queue waits. ${reply.waitingFor} Nothing was merged.`);
  }, []);

  const act = useCallback(async (name: string, body: Record<string, unknown>) => {
    setBusy(name);
    const reply = await ask(projectRoot, body).catch(() => ({ ok: false, reason: 'Your Mac did not answer. Nothing was changed.' }) as Reply);
    setBusy(null);
    if (name === 'run' && reply.ok) setNote(`${reply.merged?.length ?? 0} merged, ${reply.held?.length ?? 0} held.`);
    else if (name !== 'list') setNote(reply.reason ?? null);
    apply(reply);
  }, [projectRoot, apply]);

  useEffect(() => {
    void act('list', { action: 'list' });
    const again = () => void act('list', { action: 'list' });
    window.addEventListener(MERGE_QUEUE_CHANGED, again);
    return () => window.removeEventListener(MERGE_QUEUE_CHANGED, again);
  }, [act]);

  const items = queue?.items.filter((item) => item.status !== 'merged') ?? [];
  const merged = queue?.items.filter((item) => item.status === 'merged') ?? [];
  if (!queue || queue.items.length === 0) return null;
  const waiting = items.filter((item) => item.status === 'waiting');

  return (
    <section aria-label="Merge queue" className="min-w-0 rounded-lg border border-ink-700 bg-ink-900 px-3 py-2.5 text-[13px] leading-5 text-ink-200">
      <div className="flex flex-wrap items-center gap-2">
        <Workflow size={16} aria-hidden className="shrink-0 text-accent-cool" />
        <p className="mr-auto font-medium text-ink-100">Merge queue</p>
        <Button icon={Play} tone="go" filled className="min-h-9" disabled={busy !== null || queue.paused || waiting.length === 0} busy={busy === 'next'} onClick={() => void act('next', { action: 'run', mode: 'next' })}>Merge next</Button>
        <Button className="min-h-9" disabled={busy !== null || queue.paused || waiting.length === 0} busy={busy === 'all'} onClick={() => void act('all', { action: 'run', mode: 'all' })}>Merge all that pass</Button>
        <IconButton icon={queue.paused ? Play : Pause} label={queue.paused ? 'Resume the queue' : 'Pause the queue'} tone="plain" disabled={busy !== null} onClick={() => void act('pause', { action: queue.paused ? 'resume' : 'pause' })} />
      </div>
      {queue.paused && <p className="mt-1 text-ink-300">Paused. Nothing starts until you resume.</p>}
      {queue.waitingFor && <p className="mt-1 break-words text-warn">The queue waits. {queue.waitingFor} Commit or put them aside, then merge again.</p>}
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
