'use client';

import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import { IconButton } from '@/components/ui';
import type { ChangedPath } from '@/lib/code-space/runtime/gitManager';
import { Counts, Diff } from '../parts';
import { changeName, readDiff } from './gitApi';

type Shown = { state: 'loading' } | { state: 'ready'; text: string; cut: boolean } | { state: 'failed'; said: string };

/** The changed files: a tick to commit each one, a tap to read its diff, and a discard. Every file is ticked by default. */
export function GitChanges({ projectId, files, unchecked, live, busy, onToggle, onDiscard }: { projectId: string; files: ChangedPath[]; unchecked: ReadonlySet<string>; live: boolean; busy: boolean; onToggle: (path: string) => void; onDiscard: (path: string) => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const [shown, setShown] = useState<Record<string, Shown>>({});

  const show = async (file: ChangedPath) => {
    if (open === file.path) return setOpen(null);
    setOpen(file.path);
    if (shown[file.path]?.state === 'ready') return;
    setShown((now) => ({ ...now, [file.path]: { state: 'loading' } }));
    try {
      // The unstaged part first; a file whose changes are all staged is read from the index instead.
      let view = await readDiff(projectId, { path: file.path });
      if (!view.diff && file.staged) view = await readDiff(projectId, { path: file.path, staged: true });
      setShown((now) => ({ ...now, [file.path]: { state: 'ready', text: view.diff, cut: view.cut } }));
    } catch (error) {
      setShown((now) => ({ ...now, [file.path]: { state: 'failed', said: error instanceof Error ? error.message : 'The diff could not be read.' } }));
    }
  };

  if (!files.length) return <p className="text-base text-ink-300">Nothing has changed. There is nothing to commit.</p>;
  return (
    <ul className="-mx-4 divide-y divide-ink-700 border-y border-ink-700" aria-label="Changed files">
      {files.map((file) => {
        const { letter, word } = changeName(file);
        const current = shown[file.path];
        const expanded = open === file.path;
        return (
          <li key={file.path}>
            <div className="flex min-h-12 items-center gap-1 pl-1 pr-2">
              <label className="flex h-11 w-11 shrink-0 items-center justify-center">
                <input type="checkbox" className="h-5 w-5" checked={!unchecked.has(file.path)} onChange={() => onToggle(file.path)} aria-label={`Commit ${file.path}`} />
              </label>
              <button type="button" aria-expanded={expanded} onClick={() => void show(file)} className="flex min-h-11 min-w-0 flex-1 items-center gap-2 text-left">
                <span aria-hidden className="w-4 shrink-0 font-mono text-[13px] text-ink-400">{letter}</span>
                <span className="min-w-0 flex-1 truncate font-mono text-[13px] text-ink-100"><bdi>{file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}</bdi></span>
                <span className="shrink-0 text-[13px] text-ink-400">{word}{file.staged ? ', staged' : ''}</span>
                <Counts added={file.added} removed={file.removed} />
              </button>
              <IconButton icon={Trash2} label={`Discard ${file.path}`} tone="stop" disabled={!live || busy} onClick={() => onDiscard(file.path)} className="!h-11 !w-11" />
            </div>
            {expanded && (
              <div className="pb-3">
                {current?.state === 'loading' && <p className="px-5 py-2 text-sm text-ink-400">Reading the change…</p>}
                {current?.state === 'failed' && <p role="alert" className="px-5 py-2 text-sm text-danger">{current.said}</p>}
                {current?.state === 'ready' && (current.text ? <Diff text={current.text} /> : <p className="px-5 py-2 text-sm text-ink-400">No text to show.</p>)}
                {current?.state === 'ready' && current.cut && <p className="px-5 pt-2 text-sm text-ink-400">The rest is too long for a phone. Read it on your Mac.</p>}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
