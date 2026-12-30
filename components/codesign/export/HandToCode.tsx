'use client';

import { useRouter } from 'next/navigation';
import { X } from 'lucide-react';
import { useCallback, useEffect, useId, useState } from 'react';
import { browserStore, folderName, readRecentFolders } from '@/lib/code-space/client/recentFolders';
import { storePendingRequest } from '@/lib/code-space/client/pendingRequest';
import { looksLikeFolder, packFolder, requestWords, sendHandoff, stageHandoff, type SentHandoff, type StagedHandoff } from './handoffClient';

type Phase =
  | { kind: 'staging' }
  | { kind: 'choose'; staged: StagedHandoff }
  | { kind: 'sending'; staged: StagedHandoff }
  | { kind: 'done'; sent: SentHandoff; project: string }
  | { kind: 'error'; message: string; staged?: StagedHandoff };

const OTHER = '__other__';

/** One button hands the design to Code: pick a recent project or type a folder, check the words, send. Then Code Space opens there. */
/** Mounted only while it is open: packing starts when it mounts. */
export function HandToCode({ designId, title, onClose }: { designId: string; title: string; onClose: () => void }) {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>({ kind: 'staging' });
  const [recent] = useState(() => readRecentFolders(browserStore()).map((f) => f.path));
  const [choice, setChoice] = useState<string>(recent[0] ?? OTHER);
  const [typed, setTyped] = useState('');
  const [words, setWords] = useState('');
  const titleId = useId();
  const choiceName = useId();

  /** Packs the design; the result is set once it arrives, so no state changes during the effect itself. */
  const pack = useCallback(() => stageHandoff(designId).then((staged) => {
    if (!staged.ok) {
      setPhase({ kind: 'error', message: staged.error });
      return;
    }
    setWords(requestWords(title, designId, staged.stamp));
    setPhase({ kind: 'choose', staged });
  }), [designId, title]);

  useEffect(() => {
    let live = true;
    void stageHandoff(designId).then((staged) => {
      if (!live) return;
      if (!staged.ok) {
        setPhase({ kind: 'error', message: staged.error });
        return;
      }
      setWords(requestWords(title, designId, staged.stamp));
      setPhase({ kind: 'choose', staged });
    });
    return () => {
      live = false;
    };
  }, [designId, title]);

  const staged = phase.kind === 'choose' || phase.kind === 'error' ? phase.staged : undefined;
  const folder = choice === OTHER ? typed.trim() : choice;
  const close = useCallback(() => onClose(), [onClose]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && phase.kind !== 'sending') close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [phase.kind, close]);

  const send = async (staged: StagedHandoff) => {
    if (!looksLikeFolder(folder)) {
      setPhase({ kind: 'error', message: 'Choose a project folder. It must be a full path, such as /Users/you/Projects/app.', staged });
      return;
    }
    setPhase({ kind: 'sending', staged });
    const sent = await sendHandoff(designId, staged.stamp, folder);
    if (!sent.ok) {
      setPhase({ kind: 'error', message: sent.error, staged });
      return;
    }
    // Code Space opens on the project and puts the words in the message box. They are not sent.
    storePendingRequest(browserStore(), folder, words, Date.now());
    setPhase({ kind: 'done', sent, project: folder });
    router.push('/code-space');
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onMouseDown={(e) => e.target === e.currentTarget && phase.kind !== 'sending' && close()}>
      <section role="dialog" aria-modal="true" aria-labelledby={titleId} className="grid max-h-full w-full max-w-lg gap-4 overflow-auto rounded-xl border border-ink-700 bg-ink-900 p-5 text-ink-100">
        <header className="flex items-center justify-between gap-3">
          <h2 id={titleId} className="text-base font-semibold">Hand to Code</h2>
          <button type="button" onClick={close} disabled={phase.kind === 'sending'} aria-label="Close hand to Code" className="inline-flex h-11 w-11 items-center justify-center rounded-md text-ink-300 hover:bg-ink-800 disabled:opacity-40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
            <X size={18} aria-hidden />
          </button>
        </header>

        {phase.kind === 'staging' ? <p role="status" className="text-sm text-ink-300">Packing the design for Code…</p> : null}

        {staged ? (
          <>
            <fieldset className="grid gap-2">
              <legend className="mb-1 text-sm text-ink-300">Which project?</legend>
              {recent.map((path) => (
                <label key={path} className={`flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border px-3 py-2 text-sm ${choice === path ? 'border-accent bg-accent/10' : 'border-ink-700 hover:border-ink-500'}`}>
                  <input type="radio" name={choiceName} value={path} checked={choice === path} onChange={() => setChoice(path)} className="h-4 w-4" />
                  <span className="grid min-w-0">
                    <span className="font-medium">{folderName(path)}</span>
                    <span className="truncate text-xs text-ink-400">{path}</span>
                  </span>
                </label>
              ))}
              <label className={`flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border px-3 py-2 text-sm ${choice === OTHER ? 'border-accent bg-accent/10' : 'border-ink-700 hover:border-ink-500'}`}>
                <input type="radio" name={choiceName} value={OTHER} checked={choice === OTHER} onChange={() => setChoice(OTHER)} className="h-4 w-4" />
                Another folder
              </label>
              {choice === OTHER ? (
                <input value={typed} onChange={(e) => setTyped(e.target.value)} aria-label="Project folder path" placeholder="/Users/you/Projects/app" className="h-11 rounded-md border border-ink-700 bg-ink-950 px-3 text-sm text-ink-100" />
              ) : null}
            </fieldset>

            <label className="grid gap-1 text-sm text-ink-300">
              What should Code do? (not sent yet)
              <textarea value={words} onChange={(e) => setWords(e.target.value)} rows={4} maxLength={4000} className="rounded-md border border-ink-700 bg-ink-950 p-3 text-sm text-ink-100" />
            </label>
            <p className="text-xs text-ink-400">The design goes to {packFolder(designId, staged.stamp)} inside the project. Nothing else in the project is changed.</p>

            {phase.kind === 'error' ? <p role="alert" className="text-sm text-red-300">{phase.message}</p> : null}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={close} className="h-11 rounded-md px-4 text-sm text-ink-300 hover:bg-ink-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">Cancel</button>
              <button type="button" onClick={() => void send(staged)} disabled={!folder} className="h-11 rounded-md bg-accent px-4 text-sm font-medium text-ink-950 disabled:opacity-40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
                Send to Code
              </button>
            </div>
          </>
        ) : null}

        {phase.kind === 'sending' ? <p role="status" className="text-sm text-ink-300">Writing the design into the project…</p> : null}

        {phase.kind === 'done' ? (
          <p role="status" className="text-sm text-ink-200">
            Wrote {phase.sent.files} {phase.sent.files === 1 ? 'file' : 'files'} to <span className="break-all font-medium">{phase.sent.target}</span>. Opening Code Space on {folderName(phase.project)}, with the request ready to send.
          </p>
        ) : null}

        {phase.kind === 'error' && !phase.staged ? (
          <>
            <p role="alert" className="text-sm text-red-300">{phase.message}</p>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={close} className="h-11 rounded-md px-4 text-sm text-ink-300 hover:bg-ink-800">Close</button>
              <button type="button" onClick={() => { setPhase({ kind: 'staging' }); void pack(); }} className="h-11 rounded-md bg-accent px-4 text-sm font-medium text-ink-950">Try again</button>
            </div>
          </>
        ) : null}
      </section>
    </div>
  );
}
