'use client';

import { ChevronLeft, ClipboardCopy, Copy, Download, Pencil, Redo2, RefreshCw, Save, Undo2, WrapText, X } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, ErrorLine, IconButton } from '@/components/ui';
import type { ActResult } from '@/lib/remote/types';
import { changeFiles, messageOf, readFile, type Outcome, type View } from './filesApi';
import { clearDraft, draftOf, saveDraft } from './drafts';

/** Lines shown in the reader. Editing shows the whole file. */
const READ_LINES = 2_000;
const PAIRS: Record<string, string> = { '(': ')', '[': ']', '{': '}', '"': '"', "'": "'", '`': '`' };
/** Typing within this many milliseconds is one undo step, so Undo does not step back a letter at a time. */
const TYPING_STEP_MS = 800;
const clock = (): number => Date.now();

/**
 * One file open on the phone: a numbered reader, and a plain text editor with a row of keys a phone keyboard lacks. Unsaved
 * text is kept as a draft, and a save that finds the file changed on the Mac is refused with the choice to reload or to keep.
 */
export function FileEditor({ projectId, view, onBack, onDirty, onSaved, onSaid }: {
  projectId: string;
  view: View;
  onBack: () => void;
  onDirty: (dirty: boolean) => void;
  onSaved: (outcome: Outcome) => void;
  onSaid: (result: ActResult) => void;
}) {
  const name = view.path.slice(view.path.lastIndexOf('/') + 1);
  const text = view.kind === 'text' ? view.content : '';
  const [editing, setEditing] = useState(false);
  const [wrap, setWrap] = useState(false);
  const [saved, setSaved] = useState({ text, hash: view.kind === 'text' ? view.hash : '' });
  const [draft, setDraft] = useState(text);
  const [conflict, setConflict] = useState<{ message: string; currentHash: string | null } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const [history, setHistory] = useState<{ past: string[]; future: string[] }>({ past: [], future: [] });
  const lastPush = useRef(0);
  const dirty = draft !== saved.text;
  const lines = text.split(/\r?\n/);

  useEffect(() => {
    onDirty(dirty);
  }, [dirty, onDirty]);

  // A reload or a closed tab asks first while there is unsaved text.
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  // Put back text typed before the phone was locked, if it was typed from this same copy of the file.
  useEffect(() => {
    if (view.kind !== 'text') return;
    const kept = draftOf(projectId, view.path);
    if (kept && kept.hash === view.hash && kept.text !== view.content) {
      setDraft(kept.text);
      setEditing(true);
      setNotice('Your unsaved text is back.');
    }
    // Only when the file opens. A later edit is the person's.
  }, [projectId, view]);

  const change = (next: string) => {
    const now = clock();
    if (now - lastPush.current > TYPING_STEP_MS) {
      setHistory((was) => ({ past: [...was.past.slice(-49), draft], future: [] }));
      lastPush.current = now;
    } else {
      setHistory((was) => ({ ...was, future: [] }));
    }
    setDraft(next);
    setNotice(null);
    if (next === saved.text) clearDraft(projectId, view.path);
    else saveDraft(projectId, view.path, { text: next, hash: saved.hash });
  };

  const put = (next: string, selection: number) => {
    change(next);
    requestAnimationFrame(() => {
      box.current?.setSelectionRange(selection, selection);
      box.current?.focus();
    });
  };

  const insert = (key: string) => {
    const field = box.current;
    if (!field) return;
    const start = field.selectionStart;
    const end = field.selectionEnd;
    const chosen = field.value.slice(start, end);
    const close = PAIRS[key];
    if (close) {
      const next = `${field.value.slice(0, start)}${key}${chosen}${close}${field.value.slice(end)}`;
      put(next, chosen ? start + key.length + chosen.length + close.length : start + key.length);
    } else {
      const next = `${field.value.slice(0, start)}${key}${field.value.slice(end)}`;
      put(next, start + key.length);
    }
  };

  const undo = () => {
    const previous = history.past.at(-1);
    if (previous === undefined) return;
    setHistory((was) => ({ past: was.past.slice(0, -1), future: [...was.future, draft] }));
    setDraft(previous);
    lastPush.current = 0;
    saveDraft(projectId, view.path, { text: previous, hash: saved.hash });
  };
  const redo = () => {
    const next = history.future.at(-1);
    if (next === undefined) return;
    setHistory((was) => ({ past: [...was.past, draft], future: was.future.slice(0, -1) }));
    setDraft(next);
    lastPush.current = 0;
    saveDraft(projectId, view.path, { text: next, hash: saved.hash });
  };

  const save = async (hash: string, content: string) => {
    setBusy(true);
    setProblem(null);
    const outcome = await changeFiles(projectId, { do: 'write', path: view.path, content, hash });
    setBusy(false);
    if (outcome.ok) {
      setSaved({ text: content, hash: outcome.hash ?? hash });
      setConflict(null);
      setNotice(null);
      clearDraft(projectId, view.path);
      onSaved(outcome);
      return;
    }
    if (outcome.code === 'conflict') {
      setConflict({ message: outcome.said, currentHash: outcome.currentHash ?? null });
      return;
    }
    setProblem(outcome.said);
  };

  /** Loads the Mac's copy again. The text typed here stays as a draft until it is saved or thrown away. */
  const reload = async () => {
    setBusy(true);
    try {
      const fresh = await readFile(projectId, view.path);
      if (fresh.kind === 'text') {
        setSaved({ text: fresh.content, hash: fresh.hash });
        setDraft(fresh.content);
        setConflict(null);
        clearDraft(projectId, view.path);
        setNotice('Loaded the copy on your Mac.');
      }
    } catch (error) {
      setProblem(messageOf(error));
    }
    setBusy(false);
  };

  const copyPath = () => copy(view.path, 'Copied the path.');
  const copyAll = () => copy(text, 'Copied the file.');
  const copy = async (value: string, said: string) => {
    if (!navigator.clipboard) return onSaid({ ok: false, code: 'no_copy', said: 'This browser will not copy here. Select the text instead.' });
    await navigator.clipboard.writeText(value).then(() => onSaid({ ok: true, said }), () => onSaid({ ok: false, code: 'no_copy', said: 'The copy did not work. Select the text instead.' }));
  };

  const share = async () => {
    const content = view.kind === 'text' ? new Blob([text], { type: 'text/plain' }) : view.kind === 'image' ? new Blob([Uint8Array.from(atob(view.data), (char) => char.charCodeAt(0))], { type: view.contentType }) : null;
    if (!content) return onSaid({ ok: false, code: 'no_file', said: 'This file is not text, so it is not sent from here. Open it on your Mac.' });
    const file = new File([content], name, { type: content.type });
    if (navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file], title: name }).catch(() => undefined);
      return;
    }
    const url = URL.createObjectURL(content);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };

  if (view.kind !== 'text') {
    return (
      <Frame name={name} path={view.path} onBack={onBack} onShare={share}>
        {view.kind === 'image' ? (
          <div className="p-3"><img src={`data:${view.contentType};base64,${view.data}`} alt={`Picture ${name}`} className="mx-auto max-h-[70dvh] max-w-full rounded-md" /></div>
        ) : (
          <p className="p-5 text-base text-ink-300">This file is not text, so the phone cannot show it. Open it on your Mac.</p>
        )}
      </Frame>
    );
  }

  return (
    <Frame name={name} path={view.path} onBack={onBack} onShare={share} dirty={dirty}>
      <div className="flex flex-wrap items-center gap-1 border-b border-ink-700 px-2 py-1">
        {editing ? (
          <>
            <Button icon={Save} tone="good" filled busy={busy} onClick={() => void save(saved.hash, draft)} className="min-h-11" disabled={!dirty}>Save</Button>
            <IconButton icon={X} className="!h-11 !w-11" onClick={() => setEditing(false)} label="Stop editing" tip="Stop editing" />
          </>
        ) : (
          <IconButton icon={Pencil} tone="go" className="!h-11 !w-11" onClick={() => setEditing(true)} label="Edit" tip="Edit this file" />
        )}
        <span className="flex-1" />
        <IconButton icon={WrapText} label="Wrap long lines" tip="Wrap long lines" className="!h-11 !w-11" pressed={wrap} onClick={() => setWrap((now) => !now)} />
        <IconButton icon={Copy} label="Copy path" tip="Copy the path" className="!h-11 !w-11" onClick={copyPath} />
        <IconButton icon={ClipboardCopy} label="Copy all" tip="Copy the whole file" className="!h-11 !w-11" onClick={copyAll} />
      </div>

      {notice && <p role="status" className="px-3 py-2 text-[13px] text-accent-cool">{notice}</p>}
      <div className="px-3 pt-2"><ErrorLine message={problem} /></div>
      {conflict && (
        <div className="mx-3 mt-2 rounded-lg border border-warn/60 bg-ink-900 p-3">
          <p role="alert" className="text-base text-warn">{conflict.message}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <IconButton icon={RefreshCw} className="!h-11 !w-11" onClick={() => void reload()} label="Reload" tip="Reload the file from the Mac" busy={busy} />
            <Button tone="warn" filled onClick={() => void save(conflict.currentHash ?? saved.hash, draft)} className="min-h-11" busy={busy}>Save mine anyway</Button>
          </div>
        </div>
      )}

      {editing ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <div role="toolbar" aria-label="Keys" className="flex flex-wrap gap-1 border-b border-ink-700 px-2 py-1">
            {['Tab', '(', '[', '{', '"', "'", '`'].map((key) => (
              <button key={key} type="button" onClick={() => insert(key === 'Tab' ? '\t' : key)} className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md border border-ink-600 px-2 font-mono text-base text-ink-100 active:bg-ink-800">{key}</button>
            ))}
            <IconButton icon={Undo2} label="Undo" tip="Undo" className="!h-11 !w-11" disabled={!history.past.length} onClick={undo} />
            <IconButton icon={Redo2} label="Redo" tip="Redo" className="!h-11 !w-11" disabled={!history.future.length} onClick={redo} />
          </div>
          <textarea
            ref={box}
            value={draft}
            onChange={(event) => change(event.target.value)}
            aria-label={`Edit ${name}`}
            autoCapitalize="off"
            autoCorrect="off"
            autoComplete="off"
            spellCheck={false}
            wrap={wrap ? 'soft' : 'off'}
            className={`block min-h-[60dvh] w-full flex-1 resize-none bg-ink-950 p-3 font-mono text-base leading-6 text-ink-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent ${wrap ? 'whitespace-pre-wrap' : 'whitespace-pre'}`}
          />
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto bg-ink-950">
          {!text && <p className="p-5 text-base text-ink-300">The file is empty.</p>}
          <ol className="py-2 font-mono text-base leading-6 text-ink-100">
            {lines.slice(0, READ_LINES).map((line, index) => (
              <li key={index} className={`flex ${wrap ? '' : 'min-w-max'}`}>
                <span aria-hidden className="sticky left-0 w-12 shrink-0 select-none bg-ink-950 pr-3 text-right text-ink-500">{index + 1}</span>
                <span className={`min-w-0 flex-1 pr-3 ${wrap ? 'whitespace-pre-wrap break-words' : 'whitespace-pre'}`}>
                  <span className="sr-only">{index + 1}: </span>
                  {line || ' '}
                </span>
              </li>
            ))}
          </ol>
          {lines.length > READ_LINES && <p className="px-5 pb-5 text-[13px] text-ink-400">Showing the first {READ_LINES.toLocaleString()} of {lines.length.toLocaleString()} lines. Edit to see the rest.</p>}
        </div>
      )}
    </Frame>
  );
}

/** The top of the open file: back, its name and how it is kept, and the way out with a share or download. */
function Frame({ name, path, onBack, onShare, dirty, children }: { name: string; path: string; onBack: () => void; onShare: () => void; dirty?: boolean; children: ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-1 border-b border-ink-700 py-1 pl-1 pr-2">
        <IconButton icon={ChevronLeft} label="Back to files" tip="Back to the files" className="!h-11 !w-11" onClick={onBack} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-base font-semibold text-ink-100" title={name}>{name}{dirty ? ' · not saved' : ''}</p>
          {path.includes('/') && <p className="truncate font-mono text-[13px] text-ink-400" title={path}>{path}</p>}
        </div>
        <IconButton icon={Download} label="Share or download" tip="Share or download" className="!h-11 !w-11" onClick={onShare} />
      </div>
      {children}
    </div>
  );
}
