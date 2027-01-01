'use client';
/**
 * Versions of a design, made side by side. A person asks for 2 to 6 versions, each with its own direction; they run one after
 * another and can be stopped. Keep replaces the design (or the one screen) in one change that Undo takes back.
 */
import { useEffect, useId, useRef, useState } from 'react';
import type { VersionsJob } from '@/lib/codesign/variants/job';
import { chosenModel } from '@/components/shared/chosenModel';
import { startWords, statusWord, versionActions } from './versionWords';

export interface PanelBoard {
  id: string;
  name: string;
  w: number;
  h: number;
}

interface Props {
  designId: string;
  boards: PanelBoard[];
  /** The screen the person is on. Absent when the design has no screen chosen. */
  currentBoardId?: string;
  onClose: () => void;
  /** Called after a Keep, so the design on screen is read again. */
  onKept?: () => void;
}

interface State {
  job: VersionsJob | null;
  running: boolean;
}

/** The preview scale when the width cannot be measured. Otherwise each board fills its column. */
const PREVIEW_SCALE = 0.22;

const BUTTON = 'inline-flex min-h-11 items-center justify-center rounded-md border border-ink-700 px-3 text-sm text-ink-100 hover:border-ink-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50';
const PRIMARY = 'inline-flex min-h-11 items-center justify-center rounded-md bg-accent px-4 text-sm font-medium text-ink-950 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50';

async function readError(res: Response, fallback: string): Promise<string> {
  const body = (await res.json().catch(() => null)) as { error?: string } | null;
  return body?.error ?? fallback;
}

export function VersionsPanel({ designId, boards, currentBoardId, onClose, onKept }: Props) {
  const titleId = useId();
  const requestId = useId();
  const [state, setState] = useState<State>({ job: null, running: false });
  const [request, setRequest] = useState('');
  const [count, setCount] = useState(3);
  const [scope, setScope] = useState<'screen' | 'design'>(currentBoardId ? 'screen' : 'design');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [compare, setCompare] = useState(false);
  const boardId = scope === 'screen' ? currentBoardId : undefined;
  const board = boards.find((b) => b.id === (currentBoardId ?? boards[0]?.id)) ?? boards[0];

  const load = async () => {
    const res = await fetch(`/api/codesign/${designId}/variants`).catch(() => null);
    if (!res || !res.ok) return;
    const body = (await res.json()) as { job: VersionsJob | null; running: boolean };
    setState({ job: body.job, running: body.running });
  };

  useEffect(() => {
    void load();
  }, [designId]);

  // While versions are being made the panel reads their state every two seconds; it does not poll when nothing is running.
  const running = state.running;
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => {
      void load();
    }, 2000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load reads the design id only
  }, [designId, running]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const send = async (body: Record<string, unknown>, fallback: string) => {
    setBusy(true);
    setError(null);
    const res = await fetch(`/api/codesign/${designId}/variants`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
    setBusy(false);
    if (!res) {
      setError(fallback);
      return null;
    }
    if (!res.ok) {
      setError(await readError(res, fallback));
      await load();
      return null;
    }
    return res.json() as Promise<{ job?: VersionsJob; revision?: number; running?: boolean }>;
  };

  const start = async () => {
    if (!request.trim()) {
      setError('Say what to make, then try again.');
      return;
    }
    const out = await send({ action: 'start', message: request.trim(), count, ...(boardId ? { boardId } : {}), ...chosenModel() }, 'The versions could not be started.');
    if (out?.job) setState({ job: out.job, running: true });
  };

  const stop = async () => {
    await send({ action: 'stop' }, 'The versions could not be stopped.');
    await load();
  };

  const goOn = async () => {
    const out = await send({ action: 'resume', ...chosenModel() }, 'The versions could not go on.');
    if (out?.job) setState({ job: out.job, running: true });
  };

  const keep = async (n: number) => {
    const out = await send({ action: 'keep', n }, 'Keep did not happen.');
    if (out?.job) {
      setState({ job: out.job, running: false });
      onKept?.();
    }
  };

  const job = state.job;
  const measured = job ? job.versions.filter((v) => v.ms !== undefined).map((v) => v.ms!) : [];
  const kept = job?.state === 'kept';
  const finished = job ? job.versions.filter((v) => v.status === 'done') : [];

  return (
    <section role="dialog" aria-modal="true" aria-labelledby={titleId} className="grid max-h-full w-full gap-4 overflow-auto rounded-xl border border-ink-700 bg-ink-900 p-5 text-ink-100">
      <div className="flex items-center justify-between gap-3">
        <h2 id={titleId} className="text-base font-semibold">Versions</h2>
        <button type="button" onClick={onClose} aria-label="Close versions" className={BUTTON}>Close</button>
      </div>

      {error ? <p role="alert" className="text-sm text-red-300">{error}</p> : null}

      {!job || kept ? (
        <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); void start(); }}>
          <label htmlFor={requestId} className="text-sm text-ink-300">What to make</label>
          <textarea id={requestId} value={request} onChange={(e) => setRequest(e.target.value)} rows={3} maxLength={4000} className="rounded-md border border-ink-700 bg-ink-950 p-2 text-sm text-ink-100" />
          <fieldset className="grid gap-2">
            <legend className="mb-1 text-sm text-ink-300">How many?</legend>
            <div className="flex flex-wrap gap-2">
              {[2, 3, 4, 5, 6].map((n) => (
                <label key={n} className={`${BUTTON} cursor-pointer ${count === n ? 'border-accent bg-accent/10' : ''}`}>
                  <input type="radio" name="versions-count" value={n} checked={count === n} onChange={() => setCount(n)} className="sr-only" />
                  {n}
                </label>
              ))}
            </div>
          </fieldset>
          {currentBoardId && board ? (
            <fieldset className="grid gap-2">
              <legend className="mb-1 text-sm text-ink-300">Which part?</legend>
              <label className="flex min-h-11 items-center gap-2 text-sm"><input type="radio" name="versions-scope" checked={scope === 'screen'} onChange={() => setScope('screen')} /> This screen: {board.name}</label>
              <label className="flex min-h-11 items-center gap-2 text-sm"><input type="radio" name="versions-scope" checked={scope === 'design'} onChange={() => setScope('design')} /> Whole design</label>
            </fieldset>
          ) : null}
          <p className="text-sm text-ink-300">{startWords(count, measured)}</p>
          <button type="submit" disabled={busy || state.running} className={PRIMARY}>Make {count} versions</button>
        </form>
      ) : null}

      {job && !kept ? (
        <div className="grid gap-3">
          <ul className="grid gap-2" aria-label="The versions">
            {job.versions.map((v) => {
              const actions = versionActions(v, false);
              return (
                <li key={v.n} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-ink-700 px-3 py-2 text-sm">
                  <span className="min-w-0 break-words">
                    <span className="font-medium">{v.name}</span>
                    <span className="ml-2 text-ink-300">{statusWord(v.status)}</span>
                  </span>
                  <span className="flex gap-2">
                    {actions.keep ? <button type="button" onClick={() => void keep(v.n)} disabled={busy} className={PRIMARY}>Keep {v.name}</button> : null}
                    {actions.goOn ? <button type="button" onClick={() => void goOn()} disabled={busy || state.running} className={BUTTON}>Go on</button> : null}
                  </span>
                </li>
              );
            })}
          </ul>
          <div className="flex flex-wrap gap-2">
            {state.running ? <button type="button" onClick={() => void stop()} disabled={busy} className={BUTTON}>Stop</button> : null}
            {!state.running && job.versions.some((v) => v.status === 'waiting') ? <button type="button" onClick={() => void goOn()} disabled={busy} className={PRIMARY}>Go on</button> : null}
            {finished.length > 0 ? <button type="button" onClick={() => setCompare((c) => !c)} aria-pressed={compare} className={BUTTON}>{compare ? 'Hide the comparison' : 'Compare'}</button> : null}
          </div>
        </div>
      ) : null}

      {job && compare && board ? (
        <div className="grid gap-3 md:grid-cols-3" aria-label="Side by side">
          {[0, ...finished.map((v) => v.n)].map((n) => (
            <Preview key={n} designId={designId} n={n} board={board} label={n === 0 ? 'Now' : job.versions.find((v) => v.n === n)?.name ?? ''} />
          ))}
        </div>
      ) : null}

    </section>
  );
}

/** One board, drawn offline in a frame that cannot run script, scaled to its column's width. */
function Preview({ designId, n, board, label }: { designId: string; n: number; board: PanelBoard; label: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(PREVIEW_SCALE);
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      const width = entry?.contentRect.width ?? 0;
      if (width > 0) setScale(width / board.w);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [board.w]);
  return (
    <figure className="grid min-w-0 gap-1 text-sm">
      <figcaption className="text-ink-300">{label}</figcaption>
      <div ref={box} className="relative w-full overflow-hidden rounded-md border border-ink-700 bg-ink-950" style={{ aspectRatio: `${board.w} / ${board.h}` }}>
        <iframe
          title={`${label} preview`}
          src={`/api/codesign/${designId}/variants/${n}/board?board=${encodeURIComponent(board.id)}`}
          sandbox=""
          width={board.w}
          height={board.h}
          style={{ position: 'absolute', left: 0, top: 0, transform: `scale(${scale})`, transformOrigin: 'top left', border: 0 }}
        />
      </div>
    </figure>
  );
}
