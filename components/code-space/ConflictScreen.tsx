'use client';

import { Bot, CheckCheck, Eye, GitMerge, Undo2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Button, Dialog } from '@/components/ui';
import type { ConflictFileView } from '@/lib/code-space/runtime/mergeFiles';

/** One conflict's choice, as the route takes it. */
type Choice = { pick: 'ours' } | { pick: 'theirs' } | { pick: 'both' } | { pick: 'manual'; text: string };
type Labels = { ours: string; theirs: string };
type Reply = {
  ok?: boolean;
  reason?: string;
  changed?: boolean;
  operation?: 'merge' | 'rebase' | null;
  labels?: Labels;
  files?: ConflictFileView[];
  preview?: { path: string; text: string; open: number };
  done?: boolean;
  note?: string;
};
export type ScreenTarget = { kind: 'folder' } | { kind: 'copy'; sessionId: string };

const WORD = 'text-[13px] leading-5';
const CHOICE = 'ui-row inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-ink-600 px-3 text-[13px] font-medium text-ink-100 hover:bg-ink-800 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent';
const CHOSEN = 'border-accent bg-accent/15 text-accent';

async function ask(projectRoot: string, target: ScreenTarget, request: Record<string, unknown>): Promise<Reply> {
  const response = await fetch('/api/code-space/merge-conflicts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ projectRoot, target, request }),
  });
  return (await response.json().catch(() => ({ ok: false, reason: 'The conflicts could not be read. Nothing was changed.' }))) as Reply;
}

/** What a file's status says in a word, for the list. */
function statusOf(file: ConflictFileView, chosen: number): string {
  if (file.kind === 'deleted_ours') return 'Deleted on your side';
  if (file.kind === 'deleted_theirs') return 'Deleted on the other side';
  if (file.kind === 'binary') return 'Binary file';
  if (chosen >= file.conflicts) return 'Ready to save';
  return `${file.conflicts - chosen} of ${file.conflicts} to choose`;
}

/**
 * The conflict screen: every conflicted file of an open merge, rebase or pull (or a copy's held merge), with each conflict's two
 * sides and the choices for them. Nothing is written until a file is saved; a file that changed on disk is reloaded, not overwritten.
 */
export function ConflictScreen({ projectRoot, target, title, onClose, onMerged }: { projectRoot: string; target: ScreenTarget; title: string; onClose: () => void; onMerged: (note: string) => void }) {
  const [reply, setReply] = useState<Reply | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [choices, setChoices] = useState<Record<string, Array<Choice | undefined>>>({});
  const [editing, setEditing] = useState<{ path: string; index: number; text: string; start: string } | null>(null);
  // Closing with a hand edit that is not saved asks first, as PromptDialog does.
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [preview, setPreview] = useState<Reply['preview'] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  // Files saved on this screen, so the agent warning can say how many of the person's choices it will not use.
  const [settled, setSettled] = useState<string[]>([]);
  // Why the conflicts could not be read, with Try again beside it.
  const [readError, setReadError] = useState<string | null>(null);

  const apply = useCallback((next: Reply) => {
    setReply(next);
    const names = next.files ?? [];
    // Keeps the file the person is on when it is still in conflict; otherwise the first one.
    setSelected((at) => (names.some((file) => file.path === at) ? at : names[0]?.path ?? null));
  }, []);

  const run = useCallback(async (name: string, request: Record<string, unknown>) => {
    setBusy(name);
    try {
      return await ask(projectRoot, target, request);
    } catch {
      return { ok: false, reason: 'Your Mac did not answer. Nothing was changed; check the merge before you try again.' } as Reply;
    } finally {
      setBusy(null);
    }
  }, [projectRoot, target]);

  const readState = useCallback(async () => {
    const first = await run('state', { action: 'state' });
    if (first.ok) {
      setReadError(null);
      apply(first);
    } else setReadError(first.reason ?? 'The conflicts could not be read.');
  }, [run, apply]);

  // Read once as the screen opens; the actions below apply their own replies.
  useEffect(() => void readState(), [readState]);

  const files = reply?.files ?? [];
  const current = files.find((file) => file.path === selected) ?? files[0];
  const labels = reply?.labels ?? { ours: 'your side', theirs: 'the other side' };
  const picked = current ? choices[current.path] ?? [] : [];
  const pickedCount = picked.filter(Boolean).length;
  const allPicked = current ? current.conflicts > 0 && pickedCount >= current.conflicts : false;

  const handEdited = (editing !== null && editing.text !== editing.start) || Object.values(choices).some((row) => row.some((choice) => choice?.pick === 'manual'));
  const dismiss = () => (handEdited ? setConfirmDiscard(true) : onClose());

  const pick = (path: string, index: number, choice: Choice | undefined) => {
    setPreview(null);
    setChoices((all) => {
      const row = [...(all[path] ?? [])];
      row[index] = choice;
      return { ...all, [path]: row };
    });
  };

  /** A save sends the hash the person was shown. A changed file comes back reloaded, with its choices cleared. */
  const save = async (file: ConflictFileView, how: Record<string, unknown>) => {
    const next = await run('save', { action: 'save', path: file.path, hash: file.hash, how });
    if (next.changed) {
      setChoices((all) => ({ ...all, [file.path]: [] }));
      setNote(next.reason ?? `${file.path} changed on disk, so it was reloaded. Nothing was overwritten.`);
    } else if (next.ok) {
      setSettled((done) => (done.includes(file.path) ? done : [...done, file.path]));
      setChoices((all) => ({ ...all, [file.path]: [] }));
      setPreview(null);
      setNote(null);
    } else setNote(next.reason ?? 'The file was not saved.');
    if (next.files) apply(next);
  };

  const showPreview = async (file: ConflictFileView) => {
    const next = await run('preview', { action: 'preview', path: file.path, choices: picked });
    if (next.preview) setPreview(next.preview);
    else setNote(next.reason ?? 'The preview could not be made.');
  };

  const finish = async () => {
    const next = await run('continue', { action: 'continue' });
    if (next.ok && next.done) onMerged(next.note ?? 'Merged.');
    else if (next.ok) {
      apply(next);
      setNote(next.note ?? null);
    } else setNote(next.reason ?? 'The merge is still open.');
  };

  const cancel = async () => {
    // Files saved here are put back with the rest of the merge, so say so before it goes.
    if (settled.length > 0 && !window.confirm(`Cancel the merge? The ${settled.length === 1 ? 'file' : `${settled.length} files`} you saved here will be undone.`)) return;
    const next = await run('cancel', { action: 'cancel' });
    if (next.ok) onMerged(next.note ?? 'Cancelled.');
    else setNote(next.reason ?? 'Nothing was cancelled.');
  };

  const agent = async () => {
    // The agent starts from the branch, so the choices made on this screen are not carried over. Say so before it goes.
    const count = settled.length;
    const warning = count > 0
      ? `The agent starts from the branch. The ${count} file${count === 1 ? '' : 's'} you settled here ${count === 1 ? 'is' : 'are'} not used. Send the rest to the agent anyway?`
      : 'The agent resolves the remaining conflicts from the branch. Send them to the agent?';
    if (!window.confirm(warning)) return;
    const next = await run('agent', { action: 'agent' });
    if (next.ok) onMerged(next.note ?? 'Sent to the conversation.');
    else setNote(next.reason ?? 'Nothing was sent.');
  };

  const actions = confirmDiscard ? (
    <div className="flex w-full flex-wrap items-center gap-2">
      <Button onClick={() => setConfirmDiscard(false)}>Keep editing</Button>
      <span className="flex-1" />
      <Button tone="stop" filled onClick={onClose}>Discard</Button>
    </div>
  ) : (
    <div className="flex w-full flex-wrap items-center gap-2">
      <Button icon={Undo2} tone="stop" disabled={busy !== null} busy={busy === 'cancel'} onClick={() => void cancel()}>Cancel the merge</Button>
      {target.kind === 'copy' && (
        <Button icon={Bot} disabled={busy !== null || files.length === 0} busy={busy === 'agent'} onClick={() => void agent()}>Let the agent solve the rest</Button>
      )}
      <span className="flex-1" />
      <Button icon={CheckCheck} tone="go" filled disabled={busy !== null || files.length > 0 || !reply?.operation} busy={busy === 'continue'} onClick={() => void finish()}>
        {files.length > 0 ? `${files.length} ${files.length === 1 ? 'file' : 'files'} left` : 'Finish the merge'}
      </Button>
    </div>
  );

  return (
    <Dialog title={title} description={reply?.operation === 'rebase' ? 'A rebase is open. Each commit is settled in turn.' : 'Settle each conflict, save each file, then finish.'} onClose={dismiss} actions={actions} width={980}>
      {confirmDiscard && <p role="alert" className={`${WORD} mb-3 text-danger`}>Discard what you typed?</p>}
      {!reply && !readError && <p className={`${WORD} text-ink-400`}>Reading the conflicts</p>}
      {!reply && readError && (
        <div role="alert" className="mb-3 space-y-2">
          <p className={`${WORD} text-warn`}>{readError}</p>
          <Button busy={busy === 'state'} onClick={() => void readState()}>Try again</Button>
        </div>
      )}
      {reply && reply.operation === null && <p className={`${WORD} text-ink-300`}>No merge is open here, so there is nothing to settle.</p>}
      {reply?.operation && files.length === 0 && <p className={`${WORD} text-ink-300`}>No file is in conflict now. Finish the merge to commit it.</p>}
      {note && <p role="status" className={`${WORD} mb-3 break-words text-warn`}>{note}</p>}
      {files.length > 0 && current && (
        <div className="flex min-h-0 flex-col gap-3 md:flex-row">
          <ul aria-label="Conflicted files" className="max-h-40 min-w-0 shrink-0 space-y-1 overflow-y-auto md:max-h-[60vh] md:w-56">
            {files.map((file) => (
              <li key={file.path}>
                <button type="button" aria-current={file.path === current.path} onClick={() => { setSelected(file.path); setPreview(null); }} className={`${WORD} flex min-h-11 w-full min-w-0 flex-col rounded-lg border px-3 py-1.5 text-left ${file.path === current.path ? 'border-accent bg-accent/10' : 'border-ink-700 hover:bg-ink-800'}`}>
                  <span className="w-full truncate font-medium text-ink-100">{file.path}</span>
                  <span className="text-ink-400">{statusOf(file, (choices[file.path] ?? []).filter(Boolean).length)}</span>
                </button>
              </li>
            ))}
          </ul>
          <section aria-label={`Conflicts in ${current.path}`} className="min-w-0 flex-1 space-y-3">
            <p className={`${WORD} break-all font-medium text-ink-100`}>{current.path}</p>
            {current.kind === 'text' && current.tooLarge && <p className={`${WORD} text-ink-300`}>This file is too large to show side by side. Take one side for the whole file.</p>}
            {current.kind === 'text' && !current.tooLarge && current.blocks.map((block, index) => {
              const chosen = picked[index];
              return (
                <div key={index} className="rounded-lg border border-ink-700 bg-ink-900 p-2">
                  <p className={`${WORD} mb-2 text-ink-400`}>Conflict {index + 1} of {current.conflicts}{chosen ? ` · ${describe(chosen, labels)}` : ''}</p>
                  <div className="grid gap-2 md:grid-cols-2">
                    <figure className="min-w-0">
                      <figcaption className={`${WORD} mb-1 truncate font-medium text-ink-200`}>{labels.ours}</figcaption>
                      <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-md bg-ink-950 p-2 font-mono text-[13px] leading-5 text-ink-100">{block.ours || '(nothing)'}</pre>
                    </figure>
                    <figure className="min-w-0">
                      <figcaption className={`${WORD} mb-1 truncate font-medium text-ink-200`}>{labels.theirs}</figcaption>
                      <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-md bg-ink-950 p-2 font-mono text-[13px] leading-5 text-ink-100">{block.theirs || '(nothing)'}</pre>
                    </figure>
                  </div>
                  {editing?.path === current.path && editing.index === index ? (
                    <div className="mt-2 space-y-2">
                      <label className="block">
                        <span className={`${WORD} mb-1 block text-ink-300`}>Edit the result for this conflict</span>
                        <textarea value={editing.text} onChange={(event) => setEditing({ ...editing, text: event.target.value })} rows={5} className="block w-full rounded-lg border border-ink-600 bg-ink-950 px-3 py-2 font-mono text-[13px] leading-5 text-ink-100" />
                      </label>
                      <div className="flex gap-2">
                        <button type="button" className={CHOICE} onClick={() => { pick(current.path, index, { pick: 'manual', text: editing.text }); setEditing(null); }}>Use this text</button>
                        <button type="button" className={CHOICE} onClick={() => setEditing(null)}>Cancel</button>
                      </div>
                    </div>
                  ) : (
                    <div className="mt-2 flex flex-wrap gap-2">
                      <button type="button" aria-pressed={chosen?.pick === 'ours'} className={`${CHOICE} ${chosen?.pick === 'ours' ? CHOSEN : ''}`} onClick={() => pick(current.path, index, { pick: 'ours' })}>Use ours</button>
                      <button type="button" aria-pressed={chosen?.pick === 'theirs'} className={`${CHOICE} ${chosen?.pick === 'theirs' ? CHOSEN : ''}`} onClick={() => pick(current.path, index, { pick: 'theirs' })}>Use theirs</button>
                      <button type="button" aria-pressed={chosen?.pick === 'both'} className={`${CHOICE} ${chosen?.pick === 'both' ? CHOSEN : ''}`} onClick={() => pick(current.path, index, { pick: 'both' })}>Both</button>
                      <button type="button" className={CHOICE} onClick={() => { const seed = [block.ours, block.theirs].filter(Boolean).join('\n'); setEditing({ path: current.path, index, text: seed, start: seed }); }}>Edit by hand</button>
                    </div>
                  )}
                </div>
              );
            })}
            {current.kind !== 'text' && (
              <p className={`${WORD} text-ink-300`}>
                {current.kind === 'deleted_ours' && `${labels.ours} deleted this file. Keep ${labels.theirs}'s version, or remove it.`}
                {current.kind === 'deleted_theirs' && `${labels.theirs} deleted this file. Keep ${labels.ours}'s version, or remove it.`}
                {current.kind === 'binary' && 'Both sides changed this binary file. Take one side whole.'}
              </p>
            )}
            <div className="flex flex-wrap gap-2 border-t border-ink-800 pt-3">
              {current.kind === 'text' && (
                <>
                  <Button disabled={busy !== null || current.tooLarge} onClick={() => void save(current, { kind: 'whole', side: 'ours' })}>Use ours for the whole file</Button>
                  <Button disabled={busy !== null || current.tooLarge} onClick={() => void save(current, { kind: 'whole', side: 'theirs' })}>Use theirs for the whole file</Button>
                </>
              )}
              {current.kind === 'binary' && (
                <>
                  <Button disabled={busy !== null} onClick={() => void save(current, { kind: 'whole', side: 'ours' })}>Use ours</Button>
                  <Button disabled={busy !== null} onClick={() => void save(current, { kind: 'whole', side: 'theirs' })}>Use theirs</Button>
                </>
              )}
              {(current.kind === 'deleted_ours' || current.kind === 'deleted_theirs') && (
                <>
                  <Button disabled={busy !== null} onClick={() => void save(current, { kind: 'deleted', keep: true })}>Keep the file</Button>
                  <Button disabled={busy !== null} onClick={() => void save(current, { kind: 'deleted', keep: false })}>Remove the file</Button>
                </>
              )}
              {current.kind === 'text' && !current.tooLarge && (
                <>
                  <Button icon={Eye} disabled={busy !== null || pickedCount === 0} onClick={() => void showPreview(current)}>Preview the result</Button>
                  <Button icon={GitMerge} tone="go" filled disabled={busy !== null || !allPicked} busy={busy === 'save'} onClick={() => void save(current, { kind: 'choices', choices: picked })}>Save this file</Button>
                </>
              )}
            </div>
            {preview && preview.path === current.path && (
              <div>
                <p className={`${WORD} mb-1 text-ink-300`}>{preview.open > 0 ? `${preview.open} still to choose. This is how the file reads so far.` : 'This is how the file will read after you save it.'}</p>
                <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md border border-ink-700 bg-ink-950 p-2 font-mono text-[13px] leading-5 text-ink-100">{preview.text}</pre>
              </div>
            )}
          </section>
        </div>
      )}
    </Dialog>
  );
}

function describe(choice: Choice, labels: Labels): string {
  if (choice.pick === 'ours') return `${labels.ours}`;
  if (choice.pick === 'theirs') return `${labels.theirs}`;
  if (choice.pick === 'both') return 'both';
  return 'edited by hand';
}

/** A short line that names a conflict's totals, for a card. */
export function conflictTotals(files: ConflictFileView[]): string {
  const blocks = files.reduce((sum, file) => sum + file.conflicts, 0);
  return files.length === 0 ? 'No file in conflict' : `${files.length} ${files.length === 1 ? 'file' : 'files'} in conflict${blocks ? `, ${blocks} ${blocks === 1 ? 'conflict' : 'conflicts'}` : ''}`;
}

