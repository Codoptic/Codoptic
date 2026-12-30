'use client';

import { Paperclip, Send, X } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { createFromBox } from './homeClient';
import { DEFAULT_KIND, EXAMPLES, KIND_CHOICES, kindChoice } from './homeModel';

export interface SystemChoice {
  id: string;
  title: string;
}

const ACCEPT = 'image/png,image/jpeg,image/gif,image/webp,image/svg+xml,font/woff2,video/mp4,video/webm';

/** The one large box on the home page: say what to design, pick the kind, attach files, then start. */
export function PromptBox({ systems, onStarted }: { systems: SystemChoice[]; onStarted: (id: string) => void }) {
  const [prompt, setPrompt] = useState('');
  const [kind, setKind] = useState(DEFAULT_KIND);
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
        onChange={(e) => setPrompt(e.target.value)}
        onKeyDown={onKey}
        rows={4}
        maxLength={4000}
        placeholder="A pitch deck of eight slides for a coffee subscription, with a bold accent colour…"
        className="min-h-28 w-full resize-y rounded-xl border border-ink-700 bg-ink-950 p-4 text-base leading-6 text-ink-100 placeholder:text-ink-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
      />

      <fieldset className="grid gap-2">
        <legend className="mb-1 text-sm text-ink-300">Kind</legend>
        <div className="flex flex-wrap gap-2">
          {KIND_CHOICES.map((k) => (
            <label key={k.id} title={k.hint} className={`inline-flex min-h-11 cursor-pointer items-center rounded-full border px-4 text-sm focus-within:outline focus-within:outline-2 focus-within:outline-accent ${kind === k.id ? 'border-accent bg-accent/15 text-ink-100' : 'border-ink-700 text-ink-300 hover:border-ink-500'}`}>
              <input type="radio" name={kindName} value={k.id} checked={kind === k.id} onChange={() => setKind(k.id)} className="sr-only" />
              {k.label}
            </label>
          ))}
        </div>
        <p className="text-xs text-ink-400">{kindChoice(kind).hint}</p>
      </fieldset>

      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={() => picker.current?.click()} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-ink-700 px-3 text-sm text-ink-200 hover:border-ink-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
          <Paperclip size={16} strokeWidth={1.8} aria-hidden />
          Attach a picture or file
        </button>
        <input ref={picker} type="file" multiple accept={ACCEPT} className="sr-only" tabIndex={-1} aria-hidden onChange={(e) => {
          setFiles((prev) => [...prev, ...Array.from(e.target.files ?? [])].slice(0, 5));
          e.target.value = '';
        }} />
        <label className="grid min-h-11 gap-1 text-sm text-ink-300" htmlFor={systemId}>
          <span className="sr-only">Design system to use</span>
          <select id={systemId} value={system} onChange={(e) => setSystem(e.target.value)} className="h-11 min-w-56 rounded-lg border border-ink-700 bg-ink-950 px-3 text-sm text-ink-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
            <option value="">Standard colours and type</option>
            {systems.map((s) => (
              <option key={s.id} value={s.id}>Colours and type of {s.title}</option>
            ))}
          </select>
        </label>
        <button type="button" onClick={start} disabled={busy || !prompt.trim()} className="ml-auto inline-flex min-h-11 items-center gap-2 rounded-lg bg-accent px-5 text-sm font-medium text-ink-950 disabled:opacity-40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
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

      {!prompt.trim() ? (
        <div className="grid gap-2">
          <p className="text-sm text-ink-400">Or start from an example</p>
          <ul className="flex flex-wrap gap-2">
            {EXAMPLES.map((e) => (
              <li key={e.text}>
                <button type="button" onClick={() => { setPrompt(e.text); setKind(e.kind); }} className="min-h-11 rounded-lg border border-ink-800 px-3 py-2 text-left text-sm text-ink-300 hover:border-ink-600 hover:text-ink-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
                  {e.text}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {notice ? <p role="status" className="text-sm text-ink-300">{notice}</p> : null}
      {error ? <p role="alert" className="text-sm text-red-300">{error}</p> : null}
    </section>
  );
}
