'use client';

import { CheckCheck, Undo2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Button, Dialog } from '@/components/ui';
import type { ConflictFileView } from '@/lib/code-space/runtime/mergeFiles';

/** The phone's conflict screen for the project folder's open merge, rebase or pull. The same actions as the Mac, stacked for a narrow screen. */
type Choice = { pick: 'ours' } | { pick: 'theirs' } | { pick: 'both' } | { pick: 'manual'; text: string };
type Labels = { ours: string; theirs: string };
interface Reply {
  ok?: boolean;
  reason?: string;
  changed?: boolean;
  operation?: 'merge' | 'rebase' | null;
  labels?: Labels;
  files?: ConflictFileView[];
  preview?: { path: string; text: string; open: number };
  done?: boolean;
  note?: string;
}

const base = (projectId: string) => `/api/phone/projects/${encodeURIComponent(projectId)}/conflicts`;
const CHOICE = 'inline-flex min-h-11 items-center rounded-lg border border-ink-600 px-3 text-[14px] font-medium text-ink-100 active:bg-ink-800 disabled:opacity-50';
const CHOSEN = 'border-accent bg-accent/15 text-accent';

async function ask(projectId: string, target: { kind: 'folder' } | { kind: 'copy'; sessionId: string }, request: Record<string, unknown>): Promise<Reply> {
  const answer = await fetch(base(projectId), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ target, request }) }).catch(() => null);
  if (!answer) return { ok: false, reason: 'No answer from your Mac. Nothing was changed; check the connection and try again.' };
  return (await answer.json().catch(() => ({ ok: false, reason: 'Your Mac did not answer clearly. Check the merge before you try again.' }))) as Reply;
}

/** The conflicts of a held merge, one file at a time: the project folder's, or a copy's when `sessionId` is given. Nothing is written until a file is saved. */
export function ConflictSheet({ projectId, sessionId, onClose, onDone }: { projectId: string; sessionId?: string; onClose: () => void; onDone: (note: string) => void }) {
  const target = sessionId ? { kind: 'copy' as const, sessionId } : { kind: 'folder' as const };
  const [reply, setReply] = useState<Reply | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [choices, setChoices] = useState<Record<string, Array<Choice | undefined>>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ path: string; index: number; text: string; start: string } | null>(null);
  // Files saved on this sheet, so Cancel can say they will be undone. Closing with an unsaved hand edit asks first.
  const [settled, setSettled] = useState<string[]>([]);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);

  const apply = useCallback((next: Reply) => {
    setReply(next);
    const names = next.files ?? [];
    setSelected((at) => (names.some((file) => file.path === at) ? at : names[0]?.path ?? null));
  }, []);

  const run = useCallback(async (name: string, request: Record<string, unknown>) => {
    setBusy(name);
    const next = await ask(projectId, target, request);
    setBusy(null);
    return next;
  }, [projectId]);

  const readState = useCallback(async () => {
    const first = await run('state', { action: 'state' });
    if (first.ok) {
      setReadError(null);
      apply(first);
    } else setReadError(first.reason ?? 'The conflicts could not be read.');
  }, [run, apply]);

  useEffect(() => void readState(), [readState]);

  const files = reply?.files ?? [];
  const current = files.find((file) => file.path === selected) ?? files[0];
  const labels = reply?.labels ?? { ours: 'your side', theirs: 'the other side' };
  const picked = current ? choices[current.path] ?? [] : [];
  const allPicked = current ? current.conflicts > 0 && picked.filter(Boolean).length >= current.conflicts : false;

  const handEdited = (editing !== null && editing.text !== editing.start) || Object.values(choices).some((row) => row.some((choice) => choice?.pick === 'manual'));
  const dismiss = () => (handEdited ? setConfirmDiscard(true) : onClose());

  const pick = (path: string, index: number, choice: Choice | undefined) => {
    setChoices((all) => {
      const row = [...(all[path] ?? [])];
      row[index] = choice;
      return { ...all, [path]: row };
    });
  };

  const save = async (file: ConflictFileView, how: Record<string, unknown>) => {
    const next = await run('save', { action: 'save', path: file.path, hash: file.hash, how });
    if (next.changed) {
      setChoices((all) => ({ ...all, [file.path]: [] }));
      setNote(next.reason ?? `${file.path} changed on disk, so it was reloaded. Nothing was overwritten.`);
    } else if (next.ok) {
      setSettled((done) => (done.includes(file.path) ? done : [...done, file.path]));
      setChoices((all) => ({ ...all, [file.path]: [] }));
      setNote(null);
    } else setNote(next.reason ?? 'The file was not saved.');
    if (next.files) apply(next);
  };

  const finish = async () => {
    const next = await run('continue', { action: 'continue' });
    if (next.ok && next.done) onDone(next.note ?? 'Merged.');
    else if (next.ok) {
      apply(next);
      setNote(next.note ?? null);
    } else setNote(next.reason ?? 'The merge is still open.');
  };

  const cancel = async () => {
    if (settled.length > 0 && !window.confirm(`Cancel the merge? The ${settled.length === 1 ? 'file' : `${settled.length} files`} you saved here will be undone.`)) return;
    const next = await run('cancel', { action: 'cancel' });
    if (next.ok) onDone(next.note ?? 'Cancelled.');
    else setNote(next.reason ?? 'Nothing was cancelled.');
  };

  const actions = confirmDiscard ? (
    <div className="flex w-full flex-col gap-2">
      <Button tone="stop" filled className="min-h-11 w-full" onClick={onClose}>Discard</Button>
      <Button className="min-h-11 w-full" onClick={() => setConfirmDiscard(false)}>Keep editing</Button>
    </div>
  ) : (
    <div className="flex w-full flex-col gap-2">
      <Button icon={CheckCheck} tone="go" filled className="min-h-12 w-full !text-base" disabled={busy !== null || files.length > 0 || !reply?.operation} busy={busy === 'continue'} onClick={() => void finish()}>
        {files.length > 0 ? `${files.length} ${files.length === 1 ? 'file' : 'files'} left to settle` : 'Finish the merge'}
      </Button>
      <div className="flex gap-2">
        <Button icon={Undo2} tone="stop" className="min-h-11 flex-1" disabled={busy !== null} busy={busy === 'cancel'} onClick={() => void cancel()}>Cancel the merge</Button>
      </div>
    </div>
  );

  return (
    <Dialog title="Settle the conflicts" description={reply?.operation === 'rebase' ? 'A rebase is open on your Mac.' : 'Each file is saved on your Mac when you save it.'} onClose={dismiss} actions={actions} width={420}>
      {confirmDiscard && <p role="alert" className="mb-3 text-[14px] text-danger">Discard what you typed?</p>}
      {!reply && !readError && <p className="text-[14px] text-ink-400">Reading the conflicts</p>}
      {!reply && readError && (
        <div role="alert" className="mb-3 space-y-2">
          <p className="text-[14px] text-warn">{readError}</p>
          <Button className="min-h-11" busy={busy === 'state'} onClick={() => void readState()}>Try again</Button>
        </div>
      )}
      {reply && reply.operation === null && <p className="text-[14px] text-ink-300">No merge is open here, so there is nothing to settle.</p>}
      {note && <p role="status" className="mb-3 break-words text-[14px] text-warn">{note}</p>}
      {files.length > 0 && current && (
        <div className="flex flex-col gap-3">
          <label className="block">
            <span className="mb-1 block text-[13px] text-ink-400">File</span>
            <select value={current.path} onChange={(event) => setSelected(event.target.value)} className="min-h-11 w-full rounded-lg border border-ink-600 bg-ink-950 px-3 text-[14px] text-ink-100">
              {files.map((file) => <option key={file.path} value={file.path}>{file.path}</option>)}
            </select>
          </label>
          <p className="break-all text-[14px] font-medium text-ink-100">{current.path}</p>
          {current.kind === 'text' && current.tooLarge && <p className="text-[14px] text-ink-300">Too large to show here. Take one side for the whole file.</p>}
          {current.kind === 'text' && !current.tooLarge && current.blocks.map((block, index) => {
            const chosen = picked[index];
            return (
              <div key={index} className="rounded-lg border border-ink-700 bg-ink-900 p-2">
                <p className="mb-2 text-[13px] text-ink-400">Conflict {index + 1} of {current.conflicts}</p>
                <p className="mb-1 text-[13px] font-medium text-ink-200">{labels.ours}</p>
                <pre className="max-h-36 overflow-auto whitespace-pre-wrap break-words rounded-md bg-ink-950 p-2 font-mono text-[13px] leading-5 text-ink-100">{block.ours || '(nothing)'}</pre>
                <p className="mb-1 mt-2 text-[13px] font-medium text-ink-200">{labels.theirs}</p>
                <pre className="max-h-36 overflow-auto whitespace-pre-wrap break-words rounded-md bg-ink-950 p-2 font-mono text-[13px] leading-5 text-ink-100">{block.theirs || '(nothing)'}</pre>
                {editing?.path === current.path && editing.index === index ? (
                  <div className="mt-2 space-y-2">
                    <textarea aria-label="The result for this conflict" value={editing.text} rows={5} onChange={(event) => setEditing({ ...editing, text: event.target.value })} className="block w-full rounded-lg border border-ink-600 bg-ink-950 px-3 py-2 font-mono text-[13px] leading-5 text-ink-100" />
                    <div className="flex gap-2">
                      <button type="button" className={CHOICE} onClick={() => { pick(current.path, index, { pick: 'manual', text: editing.text }); setEditing(null); }}>Use this text</button>
                      <button type="button" className={CHOICE} onClick={() => setEditing(null)}>Cancel</button>
                    </div>
                  </div>
                ) : (
                  <div className="mt-2 grid grid-cols-2 gap-2">
                    <button type="button" aria-pressed={chosen?.pick === 'ours'} className={`${CHOICE} ${chosen?.pick === 'ours' ? CHOSEN : ''}`} onClick={() => pick(current.path, index, { pick: 'ours' })}>Use ours</button>
                    <button type="button" aria-pressed={chosen?.pick === 'theirs'} className={`${CHOICE} ${chosen?.pick === 'theirs' ? CHOSEN : ''}`} onClick={() => pick(current.path, index, { pick: 'theirs' })}>Use theirs</button>
                    <button type="button" aria-pressed={chosen?.pick === 'both'} className={`${CHOICE} ${chosen?.pick === 'both' ? CHOSEN : ''}`} onClick={() => pick(current.path, index, { pick: 'both' })}>Both</button>
                    <button type="button" className={CHOICE} onClick={() => { const seed = [block.ours, block.theirs].filter(Boolean).join('\n'); setEditing({ path: current.path, index, text: seed, start: seed }); }}>Edit by hand</button>
                  </div>
                )}
              </div>
            );
          })}
          {current.kind === 'binary' && <p className="text-[14px] text-ink-300">Both sides changed this binary file. Take one side whole.</p>}
          {(current.kind === 'deleted_ours' || current.kind === 'deleted_theirs') && <p className="text-[14px] text-ink-300">One side deleted this file. Keep it or remove it.</p>}
          <div className="flex flex-col gap-2 border-t border-ink-800 pt-3">
            {current.kind === 'text' && !current.tooLarge && (
              <Button tone="go" filled className="min-h-11 w-full" disabled={busy !== null || !allPicked} busy={busy === 'save'} onClick={() => void save(current, { kind: 'choices', choices: picked })}>Save this file</Button>
            )}
            {(current.kind === 'text' || current.kind === 'binary') && (
              <div className="grid grid-cols-2 gap-2">
                <Button className="min-h-11" disabled={busy !== null || current.tooLarge} onClick={() => void save(current, { kind: 'whole', side: 'ours' })}>Ours for whole file</Button>
                <Button className="min-h-11" disabled={busy !== null || current.tooLarge} onClick={() => void save(current, { kind: 'whole', side: 'theirs' })}>Theirs for whole file</Button>
              </div>
            )}
            {(current.kind === 'deleted_ours' || current.kind === 'deleted_theirs') && (
              <div className="grid grid-cols-2 gap-2">
                <Button className="min-h-11" disabled={busy !== null} onClick={() => void save(current, { kind: 'deleted', keep: true })}>Keep the file</Button>
                <Button className="min-h-11" disabled={busy !== null} onClick={() => void save(current, { kind: 'deleted', keep: false })}>Remove the file</Button>
              </div>
            )}
          </div>
        </div>
      )}
    </Dialog>
  );
}
