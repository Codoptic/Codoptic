'use client';

import { Check, CircleCheck, Download, ListChecks, MessageSquarePlus, Redo2, RotateCw, Send, Trash2, Undo2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Button, Dialog, IconButton } from '@/components/ui';
import type { ActResult, ChangedFile, ChangesView } from '@/lib/remote/types';
import { commentMessage, type Comment } from './brief';
import { send } from './connection';
import { FileViewer } from './FileViewer';
import { Counts, Diff, Waiting } from './parts';
import { keep as keepFor, keptAt } from './kept';
import { startPhoneReview } from './ReviewSheet';

/** Reading a run's changes: tick a file off, undo it, or say what should be different on the very line. */
export function ChangesSheet({ runId, canSay, live, onClose, onSaid, onReview }: { runId: string; canSay: boolean; live: boolean; onClose: () => void; onSaid: (result: ActResult) => void; onReview?: (id: string) => void }) {
  const [view, setView] = useState<ChangesView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [read, setRead] = useState<ReadonlySet<string>>(new Set());
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  // Comments not sent yet are kept on this phone for a day: a reload or a lock does not lose them.
  const [comments, setComments] = useState<Comment[]>(() => keptAt<Comment[]>(`comments:${runId}`) ?? []);
  useEffect(() => keepFor(`comments:${runId}`, comments), [runId, comments]);
  const [writing, setWriting] = useState<Comment | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  const load = useCallback(async () => {
    const answer = await fetch(`/api/phone/runs/${encodeURIComponent(runId)}/changes`).catch(() => null);
    if (!answer?.ok) return setProblem('The changes could not be loaded.');
    const next = (await answer.json()) as ChangesView;
    setView(next);
    setOpen((now) => (now.size || next.files.length !== 1 ? now : new Set([next.files[0]!.path])));
  }, [runId]);
  useEffect(() => void load(), [load]);

  const flip = (set: ReadonlySet<string>, path: string) => {
    const next = new Set(set);
    if (!next.delete(path)) next.add(path);
    return next;
  };
  const undo = async (file: ChangedFile) => {
    setBusy(file.path);
    setProblem(null);
    const result = await send('act', { do: 'file', runId, path: file.path, undo: file.now !== 'undone' });
    setBusy(null);
    if (result.ok) setSaid(result.said);
    else setProblem(result.said);
    await load();
  };
  const keepFile = async (file: ChangedFile) => {
    setBusy(file.path);
    setProblem(null);
    const result = await send('act', { do: 'file', runId, path: file.path, undo: false });
    setBusy(null);
    if (result.ok) setSaid(result.said);
    else setProblem(result.said);
    await load();
  };
  const hunk = async (file: ChangedFile, id: string, undo: boolean) => {
    setBusy(`${file.path}:${id}`);
    setProblem(null);
    const result = await send('act', { do: 'hunk', runId, path: file.path, hunk: id, undo });
    setBusy(null);
    if (result.ok) setSaid(result.said);
    else setProblem(result.said);
    await load();
  };
  const sendComments = async () => {
    setBusy('comments');
    setProblem(null);
    const result = await send('act', { do: 'say', runId, text: commentMessage(comments).slice(0, 8_000) });
    setBusy(null);
    if (!result.ok) return setProblem(result.said);
    setComments([]);
    onSaid(result);
    onClose();
  };
  const keep = () => {
    if (!writing?.text.trim()) return;
    setComments([...comments, { ...writing, text: writing.text.trim() }]);
    setWriting(null);
  };

  const total = view?.files.reduce((sum, file) => ({ added: sum.added + file.added, removed: sum.removed + file.removed }), { added: 0, removed: 0 });
  const actions = writing ? (
    <form className="flex w-full flex-col gap-2" onSubmit={(event) => { event.preventDefault(); keep(); }}>
      <label className="block">
        <span className="mb-1 block truncate text-sm text-ink-300">{writing.path.split('/').pop()}{writing.line ? `, line ${writing.line}` : ''}{writing.code?.trim() && <code className="ml-2 font-mono text-[13px] text-ink-400">{writing.code.trim()}</code>}</span>
        <textarea autoFocus rows={3} maxLength={1_000} value={writing.text} onChange={(event) => setWriting({ ...writing, text: event.target.value })} placeholder="What should be different?" className="block w-full resize-none rounded-xl border border-ink-600 bg-ink-950 px-3 py-2 text-base leading-6 text-ink-100 placeholder:text-ink-500" />
      </label>
      <div className="flex gap-3"><Button className="flex-1" onClick={() => setWriting(null)}>Cancel</Button><Button type="submit" tone="go" filled className="flex-1" disabled={!writing.text.trim()}>Add comment</Button></div>
    </form>
  ) : comments.length ? (
    <Button icon={Send} tone="go" filled className="min-h-12 w-full !text-base" busy={busy === 'comments'} disabled={!live} onClick={() => void sendComments()}>{comments.length === 1 ? 'Send 1 comment' : `Send ${comments.length} comments`}</Button>
  ) : undefined;

  return (
    <Dialog title="Changed files" description={view && total ? <span className="flex flex-wrap gap-x-3">{view.files.length} {view.files.length === 1 ? 'file' : 'files'} <Counts {...total} />{view.files.length > 1 && <span>{read.size} of {view.files.length} read</span>}</span> : undefined} onClose={onClose} width={900} actions={actions}>
      {problem && <p role="alert" className="mb-3 flex flex-wrap items-center gap-x-3 text-danger">{problem}<IconButton icon={RotateCw} className="!h-11 !w-11" tone="warn" label="Try again" tip="Load the changes again" onClick={() => { setProblem(null); void load(); }} /></p>}
      {onReview && view && view.files.length > 0 && <div className="mb-3 flex justify-end"><IconButton icon={ListChecks} label="Review these changes" tip="Review" tone="change" busy={busy === 'review'} disabled={busy !== null} onClick={() => { setBusy('review'); setProblem(null); void startPhoneReview({ runId }).then((started) => { setBusy(null); if ('id' in started) onReview(started.id); else setProblem(started.error); }); }} /></div>}
      <p role="status" className={said ? 'mb-3 text-sm text-accent-cool' : 'sr-only'}>{said}</p>
      {!view && !problem && <Waiting what="The changes" onRetry={() => void load()} />}
      {view && !view.files.length && <p className="text-base text-ink-300">It has not changed any files.</p>}
      {view && view.files.length > 0 && canSay && <p className="mb-3 text-sm leading-5 text-ink-400">Tap a line to comment on it.</p>}
      <ul className="-mx-5 divide-y divide-ink-700 border-y border-ink-700">
        {view?.files.map((file) => {
          const shown = open.has(file.path);
          const mine = comments.filter((comment) => comment.path === file.path);
          return (
            <li key={file.path}>
              <button type="button" aria-expanded={shown} onClick={() => setOpen(flip(open, file.path))} className="sticky top-0 z-[1] flex min-h-12 w-full items-center gap-3 bg-ink-900 px-5 text-left">
                {read.has(file.path) && <CircleCheck size={16} role="img" aria-label="Read" className="shrink-0 text-accent-cool" />}
                <span className="min-w-0 flex-1 truncate text-left font-mono text-[13px] text-ink-100" dir="rtl"><bdi>{file.path}</bdi></span>
                {file.deleted && <span className="text-[13px] text-danger">deleted</span>}
                {file.now === 'undone' ? <span className="text-[13px] text-warn">not kept</span> : <Counts added={file.added} removed={file.removed} />}
              </button>
              {shown && (
                <>
                  <Diff text={file.diff} onLine={canSay ? (at) => setWriting({ path: file.path, line: at.line, code: at.text, text: '' }) : undefined} />
                  {file.cut && <p className="px-5 pb-3 text-sm text-ink-400">The rest is too long for a phone. Read it on your Mac.</p>}
                  {file.hunks && file.hunks.length > 1 && file.now !== 'moved_on' && (
                    <ul className="space-y-1 px-4 pb-2" aria-label="Parts of this change">
                      {file.hunks.map((part, index) => (
                        <li key={part.id} className="flex items-center gap-2">
                          <span className="min-w-0 flex-1 truncate font-mono text-[13px] text-ink-400">{part.header}</span>
                          {!part.on && <IconButton icon={Check} label={`Keep part ${index + 1}`} tip="Keep this part" tone="good" className="!h-11 !w-11" busy={busy === `${file.path}:${part.id}`} disabled={!live || busy !== null} onClick={() => void hunk(file, part.id, false)} />}
                          {part.on && <IconButton icon={Undo2} label={`Undo part ${index + 1}`} tip="Undo this part" tone="stop" className="!h-11 !w-11" busy={busy === `${file.path}:${part.id}`} disabled={!live || busy !== null} onClick={() => void hunk(file, part.id, true)} />}
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              )}
              {mine.length > 0 && (
                <ul className="space-y-2 px-5 py-3" aria-label="Your comments">
                  {mine.map((comment) => <li key={`${comment.line}:${comment.text}`} className="flex items-start gap-2 text-sm leading-5 text-ink-200"><span className="min-w-0 flex-1 break-words pt-2.5"><span className="text-ink-400">{comment.line ? `Line ${comment.line}: ` : ''}</span>{comment.text}</span><IconButton icon={Trash2} label="Remove this comment" tone="stop" className="!h-11 !w-11" onClick={() => setComments(comments.filter((other) => other !== comment))} /></li>)}
                </ul>
              )}
              {shown && (
                <div className="flex flex-wrap items-center gap-2 px-4 pb-3 pt-1">
                  <IconButton icon={CircleCheck} label={read.has(file.path) ? 'Not read yet' : 'Read'} tip={read.has(file.path) ? 'Not read yet' : 'Mark as read'} tone={read.has(file.path) ? 'good' : 'plain'} pressed={read.has(file.path)} className="!h-11 !w-11" onClick={() => { setRead(flip(read, file.path)); if (!read.has(file.path)) setOpen(flip(open, file.path)); }} />
                  {canSay && <IconButton icon={MessageSquarePlus} label="Comment" tip="Comment on this file" className="!h-11 !w-11" onClick={() => setWriting({ path: file.path, text: '' })} />}
                  {!file.deleted && <IconButton icon={Download} label="Open or save" tip="Open or save" className="!h-11 !w-11" onClick={() => setViewing(file.path)} />}
                  {view?.waiting && (file.now === 'undone' || file.now === 'partial') && <IconButton icon={Check} label="Keep this file" tip="Keep this file" tone="good" className="!h-11 !w-11" busy={busy === file.path} disabled={!live || busy !== null} onClick={() => void keepFile(file)} />}
                  {view?.waiting && (file.now === 'changed' || file.now === 'partial') && <IconButton icon={Undo2} label="Undo file" tip="Undo file" tone="stop" className="!h-11 !w-11" busy={busy === file.path} disabled={!live || busy !== null} onClick={() => void undo(file)} />}
                  {!view?.waiting && (file.now === 'changed' || file.now === 'undone' || file.now === 'partial') && <IconButton icon={file.now === 'undone' ? Redo2 : Undo2} label={file.now === 'undone' ? 'Put back' : 'Undo file'} tip={file.now === 'undone' ? 'Put back' : 'Undo file'} tone={file.now === 'undone' ? 'plain' : 'stop'} className="!h-11 !w-11" busy={busy === file.path} disabled={!live || busy !== null} onClick={() => void undo(file)} />}
                  {file.now === 'moved_on' && <p className="text-sm text-ink-400">Changed again since, so it cannot be undone here.</p>}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {view && view.more > 0 && <p className="pt-3 text-sm text-ink-400">And {view.more} more files.</p>}
      {view?.waiting && <p className="pt-3 text-sm leading-5 text-ink-400">Keep or undo each file, or one part of it. Then Keep and check the rest under “Needs you”.</p>}
      {viewing && <FileViewer runId={runId} path={viewing} onClose={() => setViewing(null)} />}
    </Dialog>
  );
}
