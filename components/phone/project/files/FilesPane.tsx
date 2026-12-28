'use client';

import { ChevronLeft, Undo2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Button, IconButton } from '@/components/ui';
import type { ActResult } from '@/lib/remote/types';
import type { PaneProps } from '../ProjectScreen';
import { clearDraft } from './drafts';
import { DeleteDialog, joinPath, LeaveDialog, MoveDialog, NameDialog } from './FileDialogs';
import { baseOf, FileList, parentOf, type Found, type ItemAction } from './FileList';
import { FileEditor } from './FileEditor';
import { changeFiles, findFiles, listFiles, messageOf, readFile, type Entry, type Outcome, type View } from './filesApi';

/** How long the Undo button stays after a delete, move, rename, save or new item. */
const UNDO_MS = 10_000;
const SEARCH_WAIT_MS = 300;

type Listing = { state: 'loading' | 'ready' | 'failed'; entries: Entry[]; leftOut: number; message?: string };
type Dialogs =
  | { kind: 'new'; what: 'file' | 'folder' }
  | { kind: 'rename' | 'duplicate' | 'delete' | 'move'; entry: Entry }
  | { kind: 'leave' };

/** A word for a copy's name: "notes copy.md", or "docs copy" for a folder. */
const copyName = (name: string, folder: boolean): string => {
  const dot = folder ? -1 : name.lastIndexOf('.');
  return dot > 0 ? `${name.slice(0, dot)} copy${name.slice(dot)}` : `${name} copy`;
};

/** A project's files on the phone: browse, search, read, edit and change, with Undo for a short time. */
export function FilesPane({ project, onSaid }: PaneProps) {
  const [folder, setFolder] = useState('');
  const [listing, setListing] = useState<Listing>({ state: 'loading', entries: [], leftOut: 0 });
  const [search, setSearch] = useState<{ text: string; mode: 'names' | 'text' }>({ text: '', mode: 'names' });
  const [found, setFound] = useState<{ items: Found[]; more: boolean; busy: boolean; message?: string } | null>(null);
  const [opened, setOpened] = useState<{ path: string; view: View | null; message?: string; key: number } | null>(null);
  const [dirty, setDirty] = useState(false);
  const [dialog, setDialog] = useState<Dialogs | null>(null);
  const [pending, setPending] = useState<(() => void) | null>(null);
  const [busy, setBusy] = useState(false);
  const [undo, setUndo] = useState<{ id: string; said: string } | null>(null);

  const loadFolder = useCallback(async (at: string) => {
    setListing((now) => ({ ...now, state: 'loading' }));
    try {
      const listed = await listFiles(project.id, at);
      setFolder(at);
      setListing({ state: 'ready', entries: listed.entries, leftOut: listed.leftOut });
    } catch (error) {
      setListing((now) => ({ ...now, state: 'failed', message: messageOf(error) }));
    }
  }, [project.id]);

  useEffect(() => {
    void loadFolder('');
  }, [loadFolder]);

  // Search waits for a pause in typing, and an answer that arrives late for an old word is dropped.
  useEffect(() => {
    const words = search.text.trim();
    if (!words) {
      setFound(null);
      return;
    }
    let gone = false;
    setFound((now) => ({ items: now?.items ?? [], more: false, busy: true }));
    const timer = setTimeout(() => {
      findFiles(project.id, search.mode === 'names' ? { q: words } : { text: words }).then(
        (answer) => {
          if (gone) return;
          const items: Found[] = search.mode === 'names' ? (answer.files ?? []).map((file) => ({ path: file.path })) : (answer.matches ?? []).map((match) => ({ path: match.path, line: match.line, text: match.text }));
          setFound({ items, more: answer.more, busy: false });
        },
        (error: unknown) => !gone && setFound({ items: [], more: false, busy: false, message: messageOf(error) }),
      );
    }, SEARCH_WAIT_MS);
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [project.id, search]);

  useEffect(() => {
    if (!undo) return;
    const timer = setTimeout(() => setUndo(null), UNDO_MS);
    return () => clearTimeout(timer);
  }, [undo]);

  const fetchOpened = async (path: string) => {
    try {
      const view = await readFile(project.id, path);
      setOpened((now) => (now && now.path === path ? { ...now, view, message: undefined } : now));
    } catch (error) {
      setOpened((now) => (now && now.path === path ? { ...now, message: messageOf(error) } : now));
    }
  };

  const showFile = (path: string) => {
    setDirty(false);
    setOpened({ path, view: null, key: 0 });
    void fetchOpened(path);
  };

  /** Runs an action that would lose unsaved text only after the person says so. */
  const guard = (action: () => void) => {
    if (dirty) {
      setPending(() => action);
      setDialog({ kind: 'leave' });
    } else action();
  };

  const run = async (body: Record<string, unknown>): Promise<Outcome> => {
    setBusy(true);
    const outcome = await changeFiles(project.id, body);
    setBusy(false);
    if (!(outcome.ok && outcome.undoId)) onSaid(outcome as ActResult);
    if (outcome.ok && outcome.undoId) setUndo({ id: outcome.undoId, said: outcome.said });
    return outcome;
  };

  const undoLast = async () => {
    if (!undo) return;
    const id = undo.id;
    setUndo(null);
    const outcome = await run({ do: 'undo', undoId: id });
    setUndo(null);
    if (!outcome.ok) return;
    void loadFolder(folder);
    // The file may be open with what was saved: show the copy the Mac now has, unless there is unsaved text to keep.
    if (opened && !dirty) {
      setOpened({ ...opened, view: null, key: opened.key + 1 });
      void fetchOpened(opened.path);
    }
  };

  const itemAction = (entry: Entry, action: ItemAction) => {
    if (action === 'copy') {
      if (!navigator.clipboard) return onSaid({ ok: false, code: 'no_copy', said: 'This browser will not copy here. Select the name instead.' });
      void navigator.clipboard.writeText(entry.path).then(() => onSaid({ ok: true, said: 'Copied the path.' }), () => onSaid({ ok: false, code: 'no_copy', said: 'The copy did not work.' }));
      return;
    }
    if (action === 'rename' || action === 'duplicate' || action === 'move' || action === 'delete') {
      setDialog({ kind: action, entry });
    }
  };

  const closeOpened = () => guard(() => {
    setOpened(null);
    setDirty(false);
  });

  const afterChange = (path: string) => {
    void loadFolder(folder);
    if (opened && (opened.path === path || opened.path.startsWith(`${path}/`))) setOpened(null);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {opened ? (
        opened.view ? (
          <FileEditor
            key={`${opened.path}:${opened.key}`}
            projectId={project.id}
            view={opened.view}
            onBack={closeOpened}
            onDirty={setDirty}
            onSaid={onSaid}
            onSaved={(outcome) => {
              if (!(outcome.ok && outcome.undoId)) onSaid(outcome as ActResult);
              if (outcome.ok && outcome.undoId) setUndo({ id: outcome.undoId, said: outcome.said });
              void loadFolder(folder);
            }}
          />
        ) : (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="flex items-center gap-2 border-b border-ink-700 p-2">
              <IconButton icon={ChevronLeft} label="Back to files" tip="Back to the files" className="!h-11 !w-11" onClick={closeOpened} />
            </div>
            {opened.message ? <p role="alert" className="p-5 text-base text-danger">{opened.message}</p> : <p role="status" className="p-5 text-base text-ink-300">Opening {baseOf(opened.path)}…</p>}
          </div>
        )
      ) : (
        <FileList
          folder={folder}
          state={listing}
          search={search}
          found={found}
          onFolder={(next) => guard(() => void loadFolder(next))}
          onOpen={(path) => guard(() => showFile(path))}
          onSearch={setSearch}
          onItem={itemAction}
          onNew={(what) => setDialog({ kind: 'new', what })}
          onRetry={() => void loadFolder(folder)}
        />
      )}

      {undo && (
        <div role="status" className="mx-3 mb-2 flex items-center gap-3 rounded-lg border border-ink-600 bg-ink-900 px-3 py-2">
          <p className="min-w-0 flex-1 truncate text-[13px] text-ink-100">{undo.said}</p>
          <IconButton icon={Undo2} tone="go" label="Undo" tip="Undo the last change" busy={busy} className="!h-11 !w-11" onClick={() => void undoLast()} />
        </div>
      )}

      {dialog?.kind === 'new' && (
        <NameDialog
          title={dialog.what === 'file' ? 'New file' : 'New folder'}
          action="Make"
          initial=""
          onClose={() => setDialog(null)}
          onSubmit={async (name) => {
            const path = joinPath(folder, name);
            const outcome = await run({ do: dialog.what === 'file' ? 'create' : 'mkdir', path });
            if (!outcome.ok) return outcome.said;
            setDialog(null);
            void loadFolder(folder);
            if (dialog.what === 'file') showFile(path);
            return null;
          }}
        />
      )}
      {dialog?.kind === 'rename' && (
        <NameDialog
          title={`Rename ${dialog.entry.name}`}
          action="Rename"
          initial={dialog.entry.name}
          onClose={() => setDialog(null)}
          onSubmit={async (name) => {
            const outcome = await run({ do: 'rename', path: dialog.entry.path, nextPath: joinPath(parentOf(dialog.entry.path), name) });
            if (!outcome.ok) return outcome.said;
            setDialog(null);
            afterChange(dialog.entry.path);
            return null;
          }}
        />
      )}
      {dialog?.kind === 'duplicate' && (
        <NameDialog
          title={`Duplicate ${dialog.entry.name}`}
          action="Duplicate"
          initial={copyName(dialog.entry.name, dialog.entry.type === 'dir')}
          onClose={() => setDialog(null)}
          onSubmit={async (name) => {
            const outcome = await run({ do: 'duplicate', path: dialog.entry.path, nextPath: joinPath(parentOf(dialog.entry.path), name) });
            if (!outcome.ok) return outcome.said;
            setDialog(null);
            void loadFolder(folder);
            return null;
          }}
        />
      )}
      {dialog?.kind === 'move' && (
        <MoveDialog
          projectId={project.id}
          entry={dialog.entry}
          busy={busy}
          onClose={() => setDialog(null)}
          onChoose={async (target) => {
            const outcome = await run({ do: 'move', path: dialog.entry.path, nextPath: joinPath(target, baseOf(dialog.entry.path)) });
            if (outcome.ok) {
              setDialog(null);
              afterChange(dialog.entry.path);
            }
          }}
        />
      )}
      {dialog?.kind === 'delete' && (
        <DeleteDialog
          name={dialog.entry.name}
          busy={busy}
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            const outcome = await run({ do: 'delete', path: dialog.entry.path });
            if (outcome.ok) {
              setDialog(null);
              afterChange(dialog.entry.path);
            }
          }}
        />
      )}
      {dialog?.kind === 'leave' && (
        <LeaveDialog
          onKeep={() => {
            setPending(null);
            setDialog(null);
          }}
          onDiscard={() => {
            const next = pending;
            setPending(null);
            setDialog(null);
            setDirty(false);
            if (opened) clearDraft(project.id, opened.path);
            next?.();
          }}
        />
      )}
    </div>
  );
}
