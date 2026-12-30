'use client';

import { Check, ChevronDown, ChevronsDownUp, ChevronsUpDown, CheckCheck, FileMinus2, FilePen, FilePlus2, Pencil, Undo2, Workflow } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { IconButton } from '@/components/ui';
import { countChanges, unifiedDiff } from '@/lib/code-space/lineDiff';
import { ChangeDiagram } from './ChangeDiagram';
import { DiffView } from './DiffView';
import type { CodeSpacePendingDiff } from './diffHunks';
import { LineNoteEditor } from './LineNotesPanel';
import { publishDiffs } from './lineNotesStore';

export interface AppliedChange {
  filePath: string;
  beforeContent: string;
  afterContent: string;
  deleted?: boolean;
  acceptedAt: number;
}

interface FileChange {
  path: string;
  diff: string;
  kind: 'new' | 'deleted' | 'changed';
  /** Set while the change waits for a decision. */
  pendingId?: string;
}

/** Every changed file once: the first version of it this conversation saw against the last. */
export function fileChanges(pending: CodeSpacePendingDiff[], applied: AppliedChange[]): FileChange[] {
  const byPath = new Map<string, { before: string; after: string; deleted: boolean }>();
  for (const change of applied) {
    const first = byPath.get(change.filePath);
    byPath.set(change.filePath, { before: first ? first.before : change.beforeContent, after: change.afterContent, deleted: Boolean(change.deleted) });
  }
  const waiting = pending.map((item): FileChange => ({ path: item.filePath, diff: item.unifiedDiff || unifiedDiff(item.filePath, item.oldContent, item.newContent), kind: item.deleted ? 'deleted' : item.oldContent ? 'changed' : 'new', pendingId: item.diffId }));
  const done = [...byPath]
    .filter(([, change]) => change.deleted || change.before !== change.after)
    .map(([path, change]): FileChange => ({ path, diff: unifiedDiff(path, change.before, change.deleted ? '' : change.after), kind: change.deleted ? 'deleted' : change.before ? 'changed' : 'new' }));
  return [...waiting, ...done];
}

const ICON = { new: FilePlus2, deleted: FileMinus2, changed: FilePen };
const COLOUR = { new: 'text-accent-cool', deleted: 'text-danger', changed: 'text-accent-warm' };
const WORD = { new: 'New file', deleted: 'Deleted', changed: 'Changed' };

export function ChangesPane({ pending, applied, projectRoot, projectName, onOpenFile, onKeep, onUndo }: { pending: CodeSpacePendingDiff[]; applied: AppliedChange[]; projectRoot?: string; projectName?: string; onOpenFile: (path: string) => void; onKeep: (diffId: string) => void; onUndo: (diffId: string) => void }) {
  const files = useMemo(() => fileChanges(pending, applied).map((file) => ({ ...file, ...countChanges(file.diff) })), [pending, applied]);
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const [undoAsked, setUndoAsked] = useState(false);
  const [drawn, setDrawn] = useState(false);
  // Line notes compare against these, so a note can say when its line has moved on.
  const [draft, setDraft] = useState<{ path: string; rows: Array<{ line: number; text: string }> } | null>(null);
  useEffect(() => publishDiffs(new Map(files.map((file) => [file.path, file.diff]))), [files]);
  if (!files.length) {
    return <p className="mx-auto max-w-xs px-4 py-10 text-center text-[13px] leading-5 text-ink-400">Nothing has changed in this conversation yet. Each file the agent edits appears here with what it changed.</p>;
  }
  const added = files.reduce((sum, file) => sum + file.additions, 0);
  const removed = files.reduce((sum, file) => sum + file.deletions, 0);
  const waiting = files.filter((file) => file.pendingId);
  const allClosed = files.every((file) => closed.has(file.path));
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ConfirmDialog
        open={undoAsked && waiting.length > 0}
        title={`Undo ${waiting.length} waiting changes?`}
        message={`${waiting.slice(0, 4).map((file) => file.path).join(', ')}${waiting.length > 4 ? ` and ${waiting.length - 4} more` : ''}. The agent's edits to these files are dropped.`}
        confirmLabel="Undo them"
        onCancel={() => setUndoAsked(false)}
        onConfirm={() => {
          setUndoAsked(false);
          waiting.forEach((file) => onUndo(file.pendingId!));
        }}
      />
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-ink-700 pl-4 pr-2 text-[13px]">
        <span className="text-ink-200">{files.length === 1 ? '1 file' : `${files.length} files`}</span>
        <span className="tabular-nums text-accent-cool">+{added}</span>
        <span className="tabular-nums text-danger">-{removed}</span>
        <span className="ml-auto flex">
          {waiting.length > 1 && (
            <>
              <IconButton icon={Undo2} label="Undo all waiting changes" tone="stop" size="sm" onClick={() => setUndoAsked(true)} />
              <IconButton icon={CheckCheck} label="Keep all waiting changes" tone="good" size="sm" onClick={() => waiting.forEach((file) => onKeep(file.pendingId!))} />
            </>
          )}
          {projectRoot && applied.length > 0 && <IconButton icon={Workflow} label={drawn ? 'Hide the diagram' : 'See the changes as a diagram'} pressed={drawn} size="sm" onClick={() => setDrawn(!drawn)} />}
          <IconButton icon={allClosed ? ChevronsUpDown : ChevronsDownUp} label={allClosed ? 'Open every file' : 'Close every file'} size="sm" onClick={() => setClosed(allClosed ? new Set() : new Set(files.map((file) => file.path)))} />
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {drawn && projectRoot && applied.length > 0 && <ChangeDiagram projectRoot={projectRoot} projectName={projectName} changes={applied} />}
        <p className="px-4 pt-2 text-[12px] leading-4 text-ink-500">Click a line, or drag over several, to comment on it. The comments go with your next message.</p>
        {files.map((file) => {
          const open = !closed.has(file.path);
          const Icon = ICON[file.kind];
          const name = file.path.split('/').pop();
          const folder = file.path.slice(0, -(name?.length ?? 0));
          return (
            <section key={`${file.pendingId ?? ''}${file.path}`} aria-label={file.path} className="border-b border-ink-700">
              <div className="sticky top-0 z-[1] flex items-center gap-1 bg-ink-900 pr-2">
                <button
                  type="button"
                  aria-expanded={open}
                  onClick={() => setClosed((current) => {
                    const next = new Set(current);
                    if (!next.delete(file.path)) next.add(file.path);
                    return next;
                  })}
                  className="ui-row flex min-h-10 min-w-0 flex-1 items-center gap-2 pl-2 text-left text-[13px]"
                >
                  <ChevronDown size={16} aria-hidden className={`shrink-0 text-ink-500 transition-transform duration-150 ${open ? '' : '-rotate-90'}`} />
                  <Icon size={16} role="img" aria-label={WORD[file.kind]} className={`shrink-0 ${COLOUR[file.kind]}`} />
                  <span className="min-w-0 truncate font-mono" title={file.path}><span className="text-ink-400">{folder}</span><span className="text-ink-100">{name}</span></span>
                  <span className="ml-auto shrink-0 pl-2 tabular-nums text-accent-cool">+{file.additions}</span>
                  <span className="shrink-0 tabular-nums text-danger">-{file.deletions}</span>
                </button>
                {file.kind !== 'deleted' && <IconButton icon={Pencil} label={file.pendingId ? 'Go through each change' : 'Open the file'} tone="change" size="sm" onClick={() => onOpenFile(file.path)} />}
                {file.pendingId && <IconButton icon={Undo2} label="Undo this change" tone="stop" size="sm" onClick={() => onUndo(file.pendingId!)} />}
                {file.pendingId && <IconButton icon={Check} label="Keep this change" tone="good" size="sm" onClick={() => onKeep(file.pendingId!)} />}
              </div>
              {open && (
                <div className="border-t border-ink-700 bg-ink-950">
                  <DiffView diff={file.diff} name={file.path} onNote={(rows) => setDraft({ path: file.path, rows })} />
                  {draft?.path === file.path && <LineNoteEditor key={draft.rows.map((row) => `${row.line}:${row.text}`).join('|')} path={file.path} rows={draft.rows} onDone={() => setDraft(null)} />}
                </div>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}
