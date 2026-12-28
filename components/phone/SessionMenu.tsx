'use client';

import { Archive, ArchiveRestore, Bell, BellOff, CircleHelp, Folder, FolderInput, GitBranch, GitFork, Mail, MailOpen, Pencil, Pin, PinOff, Share, SquareTerminal, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button, Dialog } from '@/components/ui';
import type { ActResult, PhoneProject, RunView } from '@/lib/remote/types';
import { send } from './connection';
import type { ProjectView } from './place';
import { markSeen, markUnread, seenUntil } from './RunRecap';

const ROW = 'flex min-h-14 w-full items-center gap-3.5 rounded-xl px-3 text-left text-base text-ink-100 active:bg-ink-800 disabled:opacity-50';

const PROJECT = [{ view: 'files', label: 'Files', icon: Folder }, { view: 'git', label: 'Git', icon: GitBranch }, { view: 'terminal', label: 'Terminal', icon: SquareTerminal }] as const;

/** What can be done with the conversation itself. Its name and its place in the list are the same on the Mac. */
export function SessionMenu({ run, live, onProject, onShare, onAside, onClose, onSaid, onGone }: { run: RunView; live: boolean; onProject: (view: ProjectView) => void; onShare: () => void; onAside: () => void; onClose: () => void; onSaid: (result: ActResult) => void; onGone: () => void }) {
  const [step, setStep] = useState<'menu' | 'rename' | 'remove' | 'move'>('menu');
  const [title, setTitle] = useState(run.title);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [projects, setProjects] = useState<PhoneProject[]>([]);
  const unread = !run.live && run.updatedAt > seenUntil(run.runId);
  useEffect(() => {
    if (step !== 'move') return undefined;
    let stale = false;
    fetch('/api/phone/projects').then((response) => response.json()).then((body: { projects?: PhoneProject[] }) => { if (!stale) setProjects(body.projects ?? []); }).catch(() => { if (!stale) setError('The projects could not be read.'); });
    return () => { stale = true; };
  }, [step]);
  const act = async (body: Record<string, unknown>, then?: () => void) => {
    setBusy(true);
    setError(null);
    const result = await send('act', body);
    setBusy(false);
    if (!result.ok) return setError(result.said);
    onSaid(result);
    onClose();
    then?.();
  };
  const problem = error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>;
  if (step === 'rename') return (
    <Dialog key="rename" title="Rename session" onClose={onClose} actions={<Button type="submit" form="rename-session" tone="go" filled className="min-h-11 w-full" busy={busy} disabled={!live || !title.trim()}>Save name</Button>}>
      <form id="rename-session" onSubmit={(event) => { event.preventDefault(); if (title.trim() && !busy && live) void act({ do: 'rename', sessionId: run.sessionId, title: title.trim() }); }}>
        <label className="block text-sm font-medium text-ink-200">Name<input data-autofocus value={title} maxLength={200} onFocus={(event) => event.target.select()} onChange={(event) => setTitle(event.target.value)} className="mt-1.5 h-12 w-full rounded-xl border border-ink-600 bg-ink-950 px-3.5 text-base text-ink-100" /></label>
        {problem}
      </form>
    </Dialog>
  );
  if (step === 'remove') return (
    <Dialog key="remove" title="Remove this session?" onClose={onClose} actions={<div className="flex w-full gap-3"><Button className="min-h-11 flex-1" onClick={onClose}>Keep it</Button><Button icon={Trash2} tone="stop" filled className="min-h-11 flex-1" busy={busy} disabled={!live} onClick={() => void act({ do: 'remove', sessionId: run.sessionId }, onGone)}>Remove</Button></div>}>
      <p className="text-base leading-6">“{run.title}” leaves the list here and on your Mac, and its history is deleted for good. Files in the project stay as they are. To keep the history, archive it instead.</p>
      {problem}
    </Dialog>
  );
  if (step === 'move') return (
    <Dialog key="move" title="Move to another project" onClose={onClose}>
      <div className="-mx-3 -my-1">
        {projects.filter((project) => project.id !== run.projectId).map((project) => (
          <button key={project.id} type="button" className={ROW} disabled={!live || busy || run.live} onClick={() => void act({ do: 'move', sessionId: run.sessionId, project: project.id })}>
            <FolderInput size={20} aria-hidden className="text-ink-400" />{project.name}
          </button>
        ))}
        {!projects.filter((project) => project.id !== run.projectId).length && <p className="px-3 py-3 text-sm text-ink-400">There is no other project to move it to.</p>}
      </div>
      {problem}
    </Dialog>
  );
  return (
    <Dialog key="menu" title={run.title} description={run.project} onClose={onClose}>
      <div className="-mx-3 -my-1">
        {run.projectId && (
          <div className="mb-1 grid grid-cols-3 gap-2 px-3 pb-2">
            {PROJECT.map(({ view, label, icon: Icon }) => <button key={view} type="button" onClick={() => { onClose(); onProject(view); }} className="flex min-h-16 flex-col items-center justify-center gap-1 rounded-xl bg-ink-850 text-sm text-ink-100 active:bg-ink-800"><Icon size={20} aria-hidden className="text-accent" />{label}</button>)}
          </div>
        )}
        <button type="button" className={ROW} onClick={() => { onClose(); onAside(); }}><CircleHelp size={20} aria-hidden className="text-accent" />Ask on the side</button>
        <button type="button" className={ROW} disabled={!live || run.live} onClick={() => void act({ do: 'fork', runId: run.runId })}><GitFork size={20} aria-hidden className="text-ink-400" />Fork</button>
        <button type="button" className={ROW} disabled={!live || run.live} onClick={() => setStep('move')}><FolderInput size={20} aria-hidden className="text-ink-400" />Move to another project</button>
        <button type="button" className={ROW} disabled={!live} onClick={() => void act({ do: 'watch', sessionId: run.sessionId, on: !run.watching })}>{run.watching ? <BellOff size={20} aria-hidden className="text-ink-400" /> : <Bell size={20} aria-hidden className="text-ink-400" />}{run.watching ? 'Stop telling me when it finishes' : 'Tell me when this finishes'}</button>
        <button type="button" className={ROW} disabled={!live} onClick={() => void act({ do: 'pin', sessionId: run.sessionId, on: !run.pinned })}>{run.pinned ? <PinOff size={20} aria-hidden className="text-ink-400" /> : <Pin size={20} aria-hidden className="text-ink-400" />}{run.pinned ? 'Unpin' : 'Pin to the top'}</button>
        <button type="button" className={ROW} disabled={!live} onClick={() => { onClose(); onShare(); }}><Share size={20} aria-hidden className="text-ink-400" />Share as a file</button>
        {!run.live && (unread
          ? <button type="button" className={ROW} onClick={() => { markSeen(run.runId, run.updatedAt); onClose(); }}><MailOpen size={20} aria-hidden className="text-ink-400" />Mark as read</button>
          : <button type="button" className={ROW} onClick={() => { markUnread(run.runId); onClose(); onGone(); }}><Mail size={20} aria-hidden className="text-ink-400" />Mark as unread</button>)}
        <button type="button" className={ROW} disabled={!live} onClick={() => setStep('rename')}><Pencil size={20} aria-hidden className="text-ink-400" />Rename</button>
        {/* Put away, not removed: the conversation stays under Archived until it is brought back. */}
        <button type="button" className={ROW} disabled={!live} onClick={() => void act({ do: 'archive', sessionId: run.sessionId, on: !run.archived })}>{run.archived ? <ArchiveRestore size={20} aria-hidden className="text-ink-400" /> : <Archive size={20} aria-hidden className="text-ink-400" />}{run.archived ? 'Bring back from Archived' : 'Archive'}</button>
        <button type="button" className={ROW} disabled={!live || run.live} onClick={() => setStep('remove')}><Trash2 size={20} aria-hidden className="text-danger" />{run.live ? 'Remove (stop it first)' : 'Remove from the list'}</button>
      </div>
    </Dialog>
  );
}
