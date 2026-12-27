'use client';

import { ChevronLeft, Folder } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button, Dialog, ErrorLine, Field, field, IconButton } from '@/components/ui';
import { listFiles, messageOf, type Entry } from './filesApi';
import { baseOf, parentOf } from './FileList';

export const joinPath = (folder: string, name: string): string => (folder ? `${folder}/${name}` : name);

/** Why a name cannot be used, or null. Slashes would make a path somewhere else. */
export function nameProblem(name: string): string | null {
  const trimmed = name.trim();
  if (!trimmed) return 'Type a name.';
  if (/[/\\]/.test(trimmed)) return 'A name cannot contain a slash.';
  if (trimmed === '.' || trimmed === '..') return 'Choose another name.';
  if (trimmed.length > 200) return 'That name is too long.';
  return null;
}

/** A name box for a new file or folder, a rename or a copy. `onSubmit` returns what went wrong, or null when it worked. */
export function NameDialog({ title, action, initial, onSubmit, onClose }: { title: string; action: string; initial: string; onSubmit: (name: string) => Promise<string | null>; onClose: () => void }) {
  const [name, setName] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const wrong = name.trim() ? nameProblem(name) : null;
  const send = async () => {
    if (nameProblem(name)) return;
    setBusy(true);
    const said = await onSubmit(name.trim());
    setBusy(false);
    setProblem(said);
  };
  return (
    <Dialog title={title} onClose={onClose} actions={<><Button tone="plain" onClick={onClose} className="min-h-11">Cancel</Button><Button tone="go" filled busy={busy} disabled={!name.trim() || !!wrong} onClick={() => void send()} className="min-h-11">{action}</Button></>}>
      <div className="space-y-3">
        <Field label="Name">
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); void send(); } }}
            data-autofocus
            autoCapitalize="off"
            autoCorrect="off"
            autoComplete="off"
            spellCheck={false}
            aria-invalid={wrong ? true : undefined}
            className={`${field} !min-h-11 font-mono`}
          />
        </Field>
        <ErrorLine message={wrong ?? problem} />
      </div>
    </Dialog>
  );
}

/** Picks a folder of the project to move something into. */
export function MoveDialog({ projectId, entry, busy, onChoose, onClose }: { projectId: string; entry: Entry; busy: boolean; onChoose: (folder: string) => void; onClose: () => void }) {
  const [at, setAt] = useState(parentOf(entry.path));
  const [folders, setFolders] = useState<Entry[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let gone = false;
    setFolders(null);
    setProblem(null);
    listFiles(projectId, at).then(
      (listed) => !gone && setFolders(listed.entries.filter((item) => item.type === 'dir' && item.path !== entry.path)),
      (error: unknown) => !gone && setProblem(messageOf(error)),
    );
    return () => {
      gone = true;
    };
  }, [projectId, at, entry.path]);
  const here = at === parentOf(entry.path);
  return (
    <Dialog title={`Move ${baseOf(entry.path)}`} description={<span className="font-mono text-[13px]">{at || 'Project'}</span>} onClose={onClose} actions={<><Button tone="plain" onClick={onClose} className="min-h-11">Cancel</Button><Button tone="change" filled busy={busy} disabled={here || !folders} onClick={() => onChoose(at)} className="min-h-11">Move here</Button></>}>
      <div className="space-y-2">
        <div className="flex items-center gap-1">
          <IconButton icon={ChevronLeft} label="Up one folder" tip="Up one folder" className="!h-11 !w-11" disabled={!at} onClick={() => setAt(parentOf(at))} />
          <span className="min-w-0 flex-1 truncate text-base text-ink-300">{here ? 'Already in this folder' : 'Choose a folder'}</span>
        </div>
        {problem && <p role="alert" className="text-base text-danger">{problem}</p>}
        {!folders && !problem && <p role="status" className="text-base text-ink-300">Loading the folders…</p>}
        {folders && !folders.length && <p className="text-base text-ink-300">No folders inside.</p>}
        <ul className="max-h-[50dvh] divide-y divide-ink-700 overflow-y-auto border-y border-ink-700">
          {folders?.map((item) => (
            <li key={item.path}>
              <button type="button" onClick={() => setAt(item.path)} className="flex min-h-11 w-full items-center gap-3 py-2 text-left text-base text-ink-100 active:bg-ink-800">
                <Folder size={20} aria-hidden className="shrink-0 text-accent" />
                <span className="truncate">{item.name}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </Dialog>
  );
}

export function DeleteDialog({ name, busy, onConfirm, onClose }: { name: string; busy: boolean; onConfirm: () => void; onClose: () => void }) {
  return (
    <Dialog title={`Delete ${name}?`} description="You can undo this for about 10 seconds." onClose={onClose} actions={<><Button tone="plain" onClick={onClose} className="min-h-11">Cancel</Button><Button tone="stop" filled busy={busy} onClick={onConfirm} className="min-h-11">Delete</Button></>}>
      <p className="text-base text-ink-300">It is moved away on your Mac. Nothing else is deleted.</p>
    </Dialog>
  );
}

export function LeaveDialog({ onKeep, onDiscard }: { onKeep: () => void; onDiscard: () => void }) {
  return (
    <Dialog title="Leave without saving?" description="The text you changed has not been saved." onClose={onKeep} actions={<><Button tone="go" filled onClick={onKeep} className="min-h-11">Keep editing</Button><Button tone="stop" onClick={onDiscard} className="min-h-11">Discard changes</Button></>}>
      <p className="text-base text-ink-300">Discarding removes the unsaved text from this phone.</p>
    </Dialog>
  );
}
