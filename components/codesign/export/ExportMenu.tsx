'use client';

import { Download, X } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { EXPORT_FORMATS, HTML_PRESS_NOTE, WORD_NOTE, countWord, sizeGroups, sizeSplitNote, type ExportFormatId } from './formats';
import { requestExport } from './exportClient';

export interface ExportBoard {
  id: string;
  name: string;
  w: number;
  h: number;
}

type Status = { kind: 'idle' } | { kind: 'working' } | { kind: 'done'; filename: string; notes: string[] } | { kind: 'error'; message: string };

/** Saves a blob the way a download link does, then lets the browser release it. */
export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** The Export button and its dialog: a format in plain words, all boards or chosen ones, progress with Cancel, then the file. */
export interface ExportMenuProps {
  designId: string;
  boards: ExportBoard[];
  /** Controlled by a header item. Without it, the dialog opens from its own Export button. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

export function ExportMenu({ designId, boards, open: openProp, onOpenChange }: ExportMenuProps) {
  const [openState, setOpenState] = useState(false);
  const controlled = openProp !== undefined;
  const open = controlled ? openProp : openState;
  const setOpen = (next: boolean) => {
    if (!controlled) setOpenState(next);
    onOpenChange?.(next);
  };
  const [format, setFormat] = useState<ExportFormatId>('pdf');
  const [scope, setScope] = useState<'all' | 'some'>('all');
  const [chosen, setChosen] = useState<Set<string>>(() => new Set(boards.map((b) => b.id)));
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  const [seconds, setSeconds] = useState(0);
  const controller = useRef<AbortController | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const formatName = `${useId()}-format`;

  const selectedIds = scope === 'all' ? boards.map((b) => b.id) : boards.map((b) => b.id).filter((id) => chosen.has(id));
  const working = status.kind === 'working';

  useEffect(() => {
    if (!working) return;
    const started = Date.now();
    const timer = setInterval(() => setSeconds(Math.round((Date.now() - started) / 1000)), 500);
    return () => clearInterval(timer);
  }, [working]);

  const close = useCallback(() => {
    controller.current?.abort();
    controller.current = null;
    if (!controlled) setOpenState(false);
    onOpenChange?.(false);
    setStatus({ kind: 'idle' });
    trigger.current?.focus();
  }, [controlled, onOpenChange]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, close]);

  const run = async () => {
    if (selectedIds.length === 0) {
      setStatus({ kind: 'error', message: 'Choose at least one board to export.' });
      return;
    }
    const abort = new AbortController();
    controller.current = abort;
    setSeconds(0);
    setStatus({ kind: 'working' });
    const outcome = await requestExport(designId, format, scope === 'all' ? undefined : selectedIds, abort.signal);
    controller.current = null;
    if (abort.signal.aborted && !outcome.ok) {
      setStatus({ kind: 'idle' });
      return;
    }
    if (!outcome.ok) {
      setStatus({ kind: 'error', message: outcome.error });
      return;
    }
    saveBlob(outcome.blob, outcome.filename);
    setStatus({ kind: 'done', filename: outcome.filename, notes: outcome.notes });
  };

  const cancel = () => {
    controller.current?.abort();
  };

  const making = EXPORT_FORMATS.find((f) => f.id === format)?.making ?? 'file';
  // Said before the export, so a person is not surprised by a ZIP: PDF and PowerPoint need one file per size.
  const splitNote = sizeSplitNote(format, sizeGroups(boards, selectedIds).length);
  const countText = `${countWord(selectedIds.length)} ${selectedIds.length === 1 ? 'board' : 'boards'}`;

  return (
    <>
      {controlled ? null : (
        <button
          ref={trigger}
          type="button"
          onClick={() => setOpen(true)}
          aria-haspopup="dialog"
          className="inline-flex h-11 items-center gap-2 rounded-lg px-3 text-sm text-ink-200 hover:bg-ink-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent md:h-9"
        >
          <Download size={16} strokeWidth={1.8} aria-hidden />
          Export
        </button>
      )}
      {open ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onMouseDown={(e) => e.target === e.currentTarget && !working && close()}>
          <section role="dialog" aria-modal="true" aria-labelledby={titleId} className="grid max-h-full w-full max-w-md gap-4 overflow-auto rounded-xl border border-ink-700 bg-ink-900 p-5 text-ink-100">
            <header className="flex items-center justify-between gap-3">
              <h2 id={titleId} className="text-base font-semibold">Export</h2>
              <button type="button" onClick={close} aria-label="Close the export" className="inline-flex h-11 w-11 items-center justify-center rounded-md text-ink-300 hover:bg-ink-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
                <X size={18} aria-hidden />
              </button>
            </header>

            {status.kind === 'working' ? (
              <div role="status" className="grid gap-3">
                <p className="text-sm">Making the {making.toLowerCase()} of {countText}… {seconds} s</p>
                <progress aria-label="Making the export" className="h-2 w-full overflow-hidden rounded-full [&::-webkit-progress-bar]:bg-ink-700 [&::-webkit-progress-value]:bg-accent" />
                <div className="flex justify-end">
                  <button type="button" onClick={cancel} className="h-11 rounded-md px-4 text-sm text-ink-200 hover:bg-ink-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">Cancel</button>
                </div>
              </div>
            ) : status.kind === 'done' ? (
              <div role="status" className="grid gap-3">
                <p className="text-sm">Saved as <span className="break-all font-medium">{status.filename}</span>.</p>
                {status.notes.length > 0 ? (
                  <ul className="grid list-disc gap-1 pl-5 text-sm text-ink-300">
                    {status.notes.map((n) => <li key={n}>{n}</li>)}
                  </ul>
                ) : (
                  <p className="text-sm text-ink-300">Everything in the design was kept.</p>
                )}
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={() => setStatus({ kind: 'idle' })} className="h-11 rounded-md px-4 text-sm text-ink-200 hover:bg-ink-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">Export again</button>
                  <button type="button" onClick={close} className="h-11 rounded-md bg-accent px-4 text-sm font-medium text-ink-950 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">Done</button>
                </div>
              </div>
            ) : (
              <>
                {/* The note is about the chosen format only: presses do not play in the web page, and Word keeps the words and pictures. */}
                {format === 'html' ? <p className="text-sm text-ink-300">{HTML_PRESS_NOTE}</p> : null}
                {format === 'docx' ? <p className="text-sm text-ink-300">{WORD_NOTE}</p> : null}
                <fieldset className="grid gap-2">
                  <legend className="mb-1 text-sm text-ink-300">What format?</legend>
                  {EXPORT_FORMATS.map((f) => (
                    <label key={f.id} className={`flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border px-3 py-2 text-sm ${format === f.id ? 'border-accent bg-accent/10' : 'border-ink-700 hover:border-ink-500'}`}>
                      <input type="radio" name={formatName} value={f.id} checked={format === f.id} onChange={() => setFormat(f.id)} className="h-4 w-4 accent-[var(--accent,#7c8cff)]" />
                      <span>{f.label}</span>
                    </label>
                  ))}
                </fieldset>

                <fieldset className="grid gap-2">
                  <legend className="mb-1 text-sm text-ink-300">Which boards?</legend>
                  <label className="flex min-h-11 items-center gap-3 text-sm">
                    <input type="radio" name={`${formatName}-scope`} checked={scope === 'all'} onChange={() => setScope('all')} className="h-4 w-4" />
                    All boards ({boards.length})
                  </label>
                  <label className="flex min-h-11 items-center gap-3 text-sm">
                    <input type="radio" name={`${formatName}-scope`} checked={scope === 'some'} onChange={() => setScope('some')} className="h-4 w-4" />
                    Only the ones I choose
                  </label>
                  {scope === 'some' ? (
                    <ul className="grid gap-1 pl-7">
                      {boards.map((b) => (
                        <li key={b.id}>
                          <label className="flex min-h-11 items-center gap-3 text-sm">
                            <input type="checkbox" checked={chosen.has(b.id)} onChange={() => setChosen((prev) => {
                              const next = new Set(prev);
                              if (next.has(b.id)) next.delete(b.id);
                              else next.add(b.id);
                              return next;
                            })} className="h-4 w-4" />
                            {b.name}
                          </label>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </fieldset>

                {splitNote ? <p role="note" className="text-sm text-ink-300">{splitNote}</p> : null}
                {status.kind === 'error' ? <p role="alert" className="text-sm text-red-300">{status.message}</p> : null}
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={close} className="h-11 rounded-md px-4 text-sm text-ink-300 hover:bg-ink-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">Cancel</button>
                  <button type="button" onClick={run} className="h-11 rounded-md bg-accent px-4 text-sm font-medium text-ink-950 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
                    Export {countText}
                  </button>
                </div>
              </>
            )}
          </section>
        </div>
      ) : null}
    </>
  );
}
