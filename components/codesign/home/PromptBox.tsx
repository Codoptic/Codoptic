'use client';

import { Paperclip, Send, X } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { createFromBox } from './homeClient';
import { KIND_CHOICES, kindChoice } from './homeModel';

export interface SystemChoice {
  id: string;
  title: string;
}

const ACCEPT = 'image/png,image/jpeg,image/gif,image/webp,image/svg+xml,font/woff2,video/mp4,video/webm';

/** The one large box on the home page: say what to design, pick the kind, attach files, then start. The page holds the words and the kind. */
export function PromptBox({
  prompt,
  onPrompt,
  kind,
  onKind,
  systems,
  onStarted,
}: {
  prompt: string;
  onPrompt: (text: string) => void;
  kind: string;
  onKind: (id: string) => void;
  systems: SystemChoice[];
  onStarted: (id: string) => void;
}) {
  const [files, setFiles] = useState<File[]>([]);
  const [system, setSystem] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const headingId = useId();
  const kindName = useId();
  const systemId = useId();

  const start = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    const made = await createFromBox({ prompt, kind, files, systemFrom: system || undefined });
    if (!made.ok) {
      setError(made.error);
      setBusy(false);
      return;
    }
    if (made.skipped.length > 0) setNotice(`Could not add ${made.skipped.join(', ')}. The design is made without ${made.skipped.length === 1 ? 'it' : 'them'}.`);
    onStarted(made.id);
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void start();
    }
  };

  return (
    <section aria-labelledby={headingId} className="grid gap-4 rounded-2xl border border-ink-700 bg-ink-900 p-5 shadow-sm md:p-6">
      <h2 id={headingId} className="text-xl font-semibold text-ink-100">What would you like to design?</h2>

      <label className="sr-only" htmlFor={`${headingId}-box`}>Describe the design</label>
      <textarea
        id={`${headingId}-box`}
        value={prompt}
        onChange={(e) => onPrompt(e.target.value)}
        onKeyDown={onKey}
        rows={3}
        maxLength={4000}
        placeholder="A pitch deck of eight slides for a coffee subscription, with a bold accent colour…"
        className="min-h-28 w-full resize-y rounded-xl border border-ink-700 bg-ink-950 p-4 text-base leading-6 text-ink-100 placeholder:text-ink-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
      />

      <fieldset className="grid gap-1">
        <legend id={kindName} className="mb-1 text-xs text-ink-400">{kind === 'auto' ? 'Kind: Auto works it out from your words' : `Kind: ${kindChoice(kind).label}`}</legend>
        {/* One row that scrolls sideways on a phone, so the newest designs below show without scrolling the page. */}
        <div role="radiogroup" aria-labelledby={kindName} className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1 [scrollbar-width:none] md:mx-0 md:flex-wrap md:px-0">
          {KIND_CHOICES.map((k) => (
            <label key={k.id} title={k.hint} className={`inline-flex min-h-11 shrink-0 cursor-pointer items-center rounded-full border px-4 text-sm focus-within:outline focus-within:outline-2 focus-within:outline-accent ${kind === k.id ? 'border-accent bg-accent/15 text-ink-100' : 'border-ink-700 text-ink-300 hover:border-ink-500'}`}>
              <input type="radio" name={kindName} value={k.id} checked={kind === k.id} onChange={() => onKind(k.id)} className="sr-only" />
              {k.label}
            </label>
          ))}
        </div>
        {kind !== 'auto' ? <p className="text-xs text-ink-400">{kindChoice(kind).hint}</p> : null}
      </fieldset>

      <div className="flex items-center gap-2">
        <button type="button" title="Attach a picture or file" onClick={() => picker.current?.click()} className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg border border-ink-700 px-3 text-sm text-ink-200 hover:border-ink-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
          <Paperclip size={16} strokeWidth={1.8} aria-hidden />
          Attach
        </button>
        <input ref={picker} type="file" multiple accept={ACCEPT} className="sr-only" tabIndex={-1} aria-hidden onChange={(e) => {
          setFiles((prev) => [...prev, ...Array.from(e.target.files ?? [])].slice(0, 5));
          e.target.value = '';
        }} />
        <label className="grid min-h-11 min-w-0 flex-1 gap-1 text-sm text-ink-300 md:flex-none" htmlFor={systemId}>
          <span className="sr-only">Design system to use</span>
          <select id={systemId} value={system} onChange={(e) => setSystem(e.target.value)} className="h-11 min-w-0 flex-1 rounded-lg border border-ink-700 bg-ink-950 px-3 text-sm text-ink-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent md:min-w-56 md:flex-none">
            <option value="">Standard colours and type</option>
            {systems.map((s) => (
              <option key={s.id} value={s.id}>Colours and type of {s.title}</option>
            ))}
          </select>
        </label>
      </div>

      <div className="flex justify-end">
        <button type="button" onClick={start} disabled={busy || !prompt.trim()} className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-accent px-5 text-sm font-medium text-ink-950 disabled:opacity-40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
          <Send size={16} strokeWidth={1.8} aria-hidden />
          {busy ? 'Starting…' : 'Start designing'}
        </button>
      </div>

      {files.length > 0 ? (
        <ul aria-label="Attached files" className="flex flex-wrap gap-2">
          {files.map((f, i) => (
            <li key={`${f.name}-${i}`} className="inline-flex min-h-11 items-center gap-2 rounded-full border border-ink-700 pl-3 text-sm text-ink-200">
              <span className="max-w-48 truncate">{f.name}</span>
              <button type="button" onClick={() => setFiles((prev) => prev.filter((_, j) => j !== i))} aria-label={`Remove ${f.name}`} className="inline-flex h-11 w-11 items-center justify-center rounded-full text-ink-400 hover:text-ink-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
                <X size={14} aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      {notice ? <p role="status" className="text-sm text-ink-300">{notice}</p> : null}
      {error ? <p role="alert" className="text-sm text-red-300">{error}</p> : null}
    </section>
  );
}
