'use client';

import { FileDiff, GitBranch, GitMerge, ListPlus, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { IconButton } from '@/components/ui';
import { MERGE_QUEUE_CHANGED } from './MergeQueuePanel';
import { Tooltip } from '@/components/ui/Tooltip';
import { ConflictScreen } from './ConflictScreen';

interface CopyStatus {
  branch: string;
  from?: string;
  startedFrom?: string;
  stackedOn?: string;
  folderKept: boolean;
  changes: Array<{ file: string; added: number; deleted: number }>;
  /** Unsaved files in the project folder: the copy does not have them. */
  notInCopy?: string[];
}
interface CopyCall {
  ok?: boolean;
  status?: CopyStatus;
  merged?: string;
  into?: string;
  reason?: string;
  conflicts?: string[];
  /** The merge is held open for the conflict screen. */
  open?: boolean;
  removed?: boolean;
  needsConfirm?: boolean;
  unsaved?: string[];
  error?: string;
}

const BUTTON = 'ui-row inline-flex min-h-11 items-center gap-2 rounded-lg border border-ink-600 px-3 text-[13px] font-medium text-ink-100 hover:bg-ink-800 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent';

type CopyAction = 'status' | 'merge' | 'delete' | 'resolve';

async function postCopy(projectRoot: string, sessionId: string, action: CopyAction, extra: Record<string, unknown> = {}): Promise<CopyCall> {
  const response = await fetch('/api/code-space/session-copy', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ projectRoot, sessionId, action, ...extra }),
  });
  return (await response.json().catch(() => ({ error: 'The copy could not be read.' }))) as CopyCall;
}

/**
 * The end of a run that worked in its own copy: its branch, and three actions on it. Each one goes through the same route, so
 * a merge that conflicts leaves the person's folder as it was and names the files, and a delete asks first when it would lose work.
 */
export function OwnCopyCard({ projectRoot, sessionId, branch, problem, removed }: { projectRoot: string; sessionId: string; branch: string; problem?: string; removed?: boolean }) {
  const [status, setStatus] = useState<CopyStatus | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [unsaved, setUnsaved] = useState<string[] | null>(null);
  const [notInCopy, setNotInCopy] = useState<string[]>([]);
  // The commit the copy was made from: a person sees what the copy starts from, and that uncommitted work is not in it.
  const [origin, setOrigin] = useState<{ startedFrom?: string; from?: string; stackedOn?: string } | null>(null);
  // Set by a merge that conflicts, until a merge goes through: the card then offers to have the conversation resolve them.
  const [conflicted, setConflicted] = useState(false);
  // Open while a conflicting merge is settled on the conflict screen.
  const [screen, setScreen] = useState(false);
  const [busy, setBusy] = useState(false);

  const call = (action: CopyAction, extra: Record<string, unknown> = {}): Promise<CopyCall> => postCopy(projectRoot, sessionId, action, extra);

  // A lost reply can hide a merge that went through, so a merge reads the branch again rather than claim nothing changed.
  const run = async (work: () => Promise<void>, lost: () => Promise<string> = async () => 'The copy could not be reached. Nothing was changed.') => {
    setBusy(true);
    try {
      await work();
    } catch {
      setNote(await lost().catch(() => 'The copy could not be reached. Check the branch before you try again.'));
    } finally {
      setBusy(false);
    }
  };

  // Read as the card opens, so the person sees what the copy lacks before they merge or delete. A failed read shows nothing extra.
  useEffect(() => {
    void postCopy(projectRoot, sessionId, 'status').then((answer) => {
      setNotInCopy(answer.status?.notInCopy ?? []);
      setOrigin(answer.status?.startedFrom ? { startedFrom: answer.status.startedFrom, from: answer.status.from, stackedOn: answer.status.stackedOn } : null);
    }).catch(() => setNotInCopy([]));
  }, [projectRoot, sessionId]);

  const seeChanges = () => run(async () => {
    const answer = await call('status');
    setNote(answer.status ? null : answer.error ?? 'The copy could not be read.');
    setStatus(answer.status ?? null);
  });

  const merge = () => run(async () => {
    const answer = await call('merge', { keep: true });
    setUnsaved(null);
    // A reply with no outcome in it is not a result: read the branch instead.
    if (!answer.ok && !answer.reason) throw new Error('The merge reply had no outcome.');
    if (answer.ok) {
      setConflicted(false);
      setNote(`Merged into ${answer.into ?? 'the branch it started from'}.`);
      return;
    }
    // A conflict is settled on the conflict screen; the folder is not changed until that merge is finished.
    if (answer.open) {
      setConflicted(true);
      setScreen(true);
      setNote(answer.reason ?? null);
      return;
    }
    setConflicted(Boolean(answer.conflicts?.length));
    const conflicts = answer.conflicts?.length ? ` Conflicting files: ${answer.conflicts.join(', ')}.` : '';
    setNote(`${answer.reason ?? 'The merge did not happen.'}${conflicts}`);
  }, async () => {
    const answer = await call('status');
    setStatus(answer.status ?? null);
    if (!answer.status) return 'The result of the merge is not known. Check the branch, then see the changes.';
    const waiting = answer.status.changes.length;
    return waiting === 0
      ? 'The result of the merge is not known. The branch has no changes waiting, so the merge may have gone through.'
      : `The result of the merge is not known. ${waiting} changed ${waiting === 1 ? 'file is' : 'files are'} still waiting on the branch.`;
  });

  // Adds the copy to the project's merge queue; the queue panel is told to read it again.
  const queueCopy = () => run(async () => {
    const response = await fetch('/api/code-space/merge-queue', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ projectRoot, action: 'add', sessionId }) });
    const answer = (await response.json().catch(() => ({ ok: false, reason: 'The queue could not be read.' }))) as { ok?: boolean; reason?: string };
    if (answer.ok) window.dispatchEvent(new Event(MERGE_QUEUE_CHANGED));
    setNote(answer.ok ? `${branch} is in the merge queue. It merges in order, after it is brought up to date and its checks pass.` : answer.reason ?? 'The copy was not queued.');
  });

  const remove = (force: boolean) => run(async () => {
    const answer = await call('delete', force ? { force: true } : {});
    if (answer.needsConfirm) {
      setUnsaved(answer.unsaved ?? []);
      return;
    }
    setUnsaved(null);
    setNote(answer.removed ? `Deleted the copy. Its branch ${branch} keeps the work.` : answer.error ?? 'The copy was not deleted.');
  });

  return (
    <section aria-label="Run in its own copy" className="min-w-0 rounded-lg border border-ink-700 bg-ink-900 px-3 py-2.5 text-[13px] leading-5 text-ink-200">
      <p className="flex min-w-0 items-center gap-2 break-all text-ink-100">
        <GitBranch size={16} aria-hidden className="shrink-0 text-accent-cool" />
        <span>Its work is on branch <span className="font-medium">{branch}</span>.</span>
      </p>
      {removed && <p className="mt-1 text-ink-400">The copy folder was removed. The branch keeps the work.</p>}
      {notInCopy.length > 0 && (
        <p className="mt-1 break-words text-warn">
          {notInCopy.length} unsaved {notInCopy.length === 1 ? 'file in your folder is' : 'files in your folder are'} not in this copy: {notInCopy.slice(0, 8).join(', ')}{notInCopy.length > 8 ? ` and ${notInCopy.length - 8} more` : ''}.
          {' '}The copy has only what was saved on its branch.
        </p>
      )}
      {origin?.startedFrom && (
        <p className="mt-1 break-words text-ink-300">{`Started from ${origin.startedFrom}${origin.from ? `, the last commit on ${origin.from}` : ''}. Uncommitted changes are not brought into a copy.`}</p>
      )}
      {origin?.stackedOn && <p className="mt-1 break-words text-ink-300">{`Stacked on ${origin.stackedOn}.`}</p>}
      {problem && <p role="status" className="mt-1 text-warn">{problem}</p>}
      <div className="mt-2 flex flex-wrap gap-2">
        <IconButton icon={FileDiff} label="See the changes" tone="plain" busy={busy} onClick={() => void seeChanges()} />
        <Tooltip text={`Merges ${branch} into ${status?.from ?? 'the branch it started from'} in your folder. A conflict opens the conflict screen; your folder changes only when the merge is finished.`} side="bottom">
          <button type="button" disabled={busy} onClick={() => void merge()} className={BUTTON}><GitMerge size={16} aria-hidden />Merge into {status?.from ?? 'the branch it started from'}</button>
        </Tooltip>
        {conflicted && (
          <button type="button" disabled={busy} onClick={() => setScreen(true)} className={BUTTON}>Open the conflict screen</button>
        )}
        <Tooltip text="Adds this copy to the project's merge queue. The queue merges copies one at a time, in order." side="bottom">
          <button type="button" disabled={busy} onClick={() => void queueCopy()} className={BUTTON}><ListPlus size={16} aria-hidden />Add to the merge queue</button>
        </Tooltip>
        <IconButton icon={Trash2} label="Delete the copy" tone="stop" disabled={busy} onClick={() => void remove(false)} />
      </div>
      {status && (
        <ul className="mt-2 space-y-0.5 tabular-nums text-ink-300">
          {status.changes.length === 0 && <li>No changes on the branch yet.</li>}
          {status.changes.map((change) => (
            <li key={change.file} className="break-all">{change.file} <span className="text-ink-400">+{change.added} −{change.deleted}</span></li>
          ))}
        </ul>
      )}
      {unsaved && (
        <div role="alert" className="mt-2 rounded-md border border-warn/60 p-2 text-warn">
          <p>The copy holds work git does not keep: {unsaved.join(', ')}. Deleting it loses those files.</p>
          <button type="button" disabled={busy} onClick={() => void remove(true)} className={`${BUTTON} mt-2 border-warn text-warn`}>Delete anyway</button>
        </div>
      )}
      {note && <p role="status" className="mt-2 break-words text-ink-200">{note}</p>}
      {screen && (
        <ConflictScreen
          projectRoot={projectRoot}
          target={{ kind: 'copy', sessionId }}
          title={`Conflicts: ${branch} into ${status?.from ?? 'the project'}`}
          onClose={() => setScreen(false)}
          onMerged={(said) => {
            setScreen(false);
            setConflicted(false);
            setNote(said);
          }}
        />
      )}
    </section>
  );
}
