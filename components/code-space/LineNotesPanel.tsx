'use client';

import { MessageSquarePlus, Pencil, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Button, IconButton } from '@/components/ui';
import { NOTE_MAX, noteStatus, type CommentRow, type LineNote } from './lineNotes';
import { addLineNote, editLineNote, removeLineNote, useLatestDiffs, useLineNotes } from './lineNotesStore';

const STATUS_WORD = { current: '', changed: 'The line has changed since this note', gone: 'No longer in the changes' } as const;

function where(note: Pick<LineNote, 'path' | 'from' | 'to'>): string {
  const name = note.path.split('/').pop() ?? note.path;
  return note.from === note.to ? `${name}, line ${note.from}` : `${name}, lines ${note.from}-${note.to}`;
}

/** The note box for picked lines, under the file's diff. Ctrl or Cmd with Enter adds the note; Escape cancels. */
export function LineNoteEditor({ path, rows, onDone }: { path: string; rows: Array<Pick<CommentRow, 'line' | 'text'>>; onDone: () => void }) {
  const [text, setText] = useState('');
  const from = Math.min(...rows.map((row) => row.line));
  const to = Math.max(...rows.map((row) => row.line));
  const add = () => {
    if (!addLineNote({ path, from, to, quoted: rows.map(({ line, text: quoted }) => ({ line, text: quoted })), text })) return;
    onDone();
  };
  return (
    <form
      aria-label="New note on changed lines"
      className="mx-3 my-2 space-y-2 rounded-xl border border-ink-600 bg-ink-900 p-3"
      onSubmit={(event) => { event.preventDefault(); add(); }}
      onKeyDown={(event) => { if (event.key === 'Escape') onDone(); }}
    >
      <label className="block text-[13px] text-ink-300">
        <span className="mb-1 block">{where({ path, from, to })}</span>
        <textarea
          autoFocus
          rows={2}
          maxLength={NOTE_MAX}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); add(); } }}
          placeholder="What should be different?"
          className="block w-full resize-none rounded-lg border border-ink-600 bg-ink-950 px-3 py-2 text-[13px] text-ink-100 placeholder:text-ink-500"
        />
      </label>
      <div className="flex justify-end gap-2">
        <Button onClick={onDone}>Cancel</Button>
        <Button type="submit" tone="go" filled disabled={!text.trim()}>Add note</Button>
      </div>
    </form>
  );
}

function NoteItem({ note, diff }: { note: LineNote; diff: string | undefined }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(note.text);
  const status = noteStatus(note, diff);
  const quoted = note.quoted[0]?.text.trim() ?? '';
  if (editing) {
    const save = () => {
      if (editLineNote(note.id, draft)) setEditing(false);
    };
    return (
      <li className="space-y-2 py-2">
        <textarea
          autoFocus
          rows={2}
          maxLength={NOTE_MAX}
          aria-label={`Edit the note on ${where(note)}`}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') setEditing(false);
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); save(); }
          }}
          className="block w-full resize-none rounded-lg border border-ink-600 bg-ink-950 px-3 py-2 text-[13px] text-ink-100"
        />
        <div className="flex justify-end gap-2">
          <Button onClick={() => { setDraft(note.text); setEditing(false); }}>Cancel</Button>
          <Button tone="go" filled disabled={!draft.trim()} onClick={save}>Save note</Button>
        </div>
      </li>
    );
  }
  return (
    <li className="flex items-start gap-2 py-1.5">
      <div className="min-w-0 flex-1 text-[13px] leading-5">
        <div className="flex flex-wrap items-center gap-x-2 text-ink-400">
          <span className="font-mono">{where(note)}</span>
          {status !== 'current' && <span className="text-warn">{STATUS_WORD[status]}</span>}
        </div>
        {quoted && <div className="truncate font-mono text-ink-500" title={quoted}>{quoted}</div>}
        <div className="break-words text-ink-100">{note.text}</div>
      </div>
      <IconButton icon={Pencil} label="Edit this note" tip="Edit" size="sm" onClick={() => { setDraft(note.text); setEditing(true); }} />
      <IconButton icon={Trash2} label="Remove this note" tip="Remove" tone="stop" size="sm" onClick={() => removeLineNote(note.id)} />
    </li>
  );
}

/** The notes waiting for the next message, above the message box. Empty when there are none. */
export function LineNotes() {
  const notes = useLineNotes();
  const diffs = useLatestDiffs();
  if (!notes.length) return null;
  return (
    <section aria-label="Notes on changed lines" className="mb-2 rounded-xl border border-ink-700 bg-ink-900 px-3 py-1">
      <h3 className="flex items-center gap-2 pt-1.5 text-[13px] font-medium text-ink-200">
        <MessageSquarePlus size={14} aria-hidden />
        {notes.length === 1 ? '1 note on a changed line' : `${notes.length} notes on changed lines`}
        <span className="font-normal text-ink-400">Sent with your next message.</span>
      </h3>
      <ul className="divide-y divide-ink-700">
        {notes.map((note) => <NoteItem key={note.id} note={note} diff={diffs.get(note.path)} />)}
      </ul>
    </section>
  );
}
