'use client';
/**
 * Versions of a design, made side by side. A person asks for 2 to 6 versions. First the directions are named and can be
 * changed; then they are made one after another and can be stopped. A paid model is asked first, with the estimate. Keep replaces
 * the design (or the one screen) in one change that Undo takes back; Keep both makes a version a design of its own.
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

/** The directions named for a request, before the start. `names` can be changed by the person. */
interface Plan {
  request: string;
  count: number;
  names: string[];
}

/** The preview scale when the width cannot be measured. Otherwise each board fills its column. */
const PREVIEW_SCALE = 0.22;

const BUTTON = 'inline-flex min-h-11 items-center justify-center rounded-md border border-ink-700 px-3 text-sm text-ink-100 hover:border-ink-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50';
const PRIMARY = 'inline-flex min-h-11 items-center justify-center rounded-md bg-accent px-4 text-sm font-medium text-ink-950 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50';

/** The versions of a design as the server has them now. Null when the server could not be read. */
async function fetchState(designId: string): Promise<{ job: VersionsJob | null; running: boolean } | null> {
  const res = await fetch(`/api/codesign/${designId}/variants`).catch(() => null);
  if (!res || !res.ok) return null;
  return (await res.json()) as { job: VersionsJob | null; running: boolean };
}

export function VersionsPanel({ designId, boards, currentBoardId, onClose, onKept }: Props) {
  const titleId = useId();
  const requestId = useId();
  const [state, setState] = useState<State>({ job: null, running: false });
  const [request, setRequest] = useState('');
  const [count, setCount] = useState(3);
  const [scope, setScope] = useState<'screen' | 'design'>(currentBoardId ? 'screen' : 'design');
  const [plan, setPlan] = useState<Plan | null>(null);
  const [asking, setAsking] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [compare, setCompare] = useState(false);
  const [step, setStep] = useState(() => Math.max(0, boards.findIndex((b) => b.id === currentBoardId)));
  const boardId = scope === 'screen' ? currentBoardId : undefined;
  const board = scope === 'screen' ? boards.find((b) => b.id === (currentBoardId ?? boards[0]?.id)) ?? boards[0] : boards[Math.min(step, boards.length - 1)] ?? boards[0];

  const load = async () => {
    const next = await fetchState(designId);
    if (next) setState(next);
  };

  useEffect(() => {
    let current = true;
    void fetchState(designId).then((next) => {
      if (current && next) setState(next);
    });
    return () => {
      current = false;
    };
  }, [designId]);

  // While versions are being made the panel reads their state every two seconds; it does not poll when nothing is running.
  const running = state.running;
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => {
      void fetchState(designId).then((next) => {
        if (next) setState(next);
      });
    }, 2000);
    return () => clearInterval(timer);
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
      const body = (await res.json().catch(() => null)) as { error?: string; needsYes?: boolean } | null;
      if (body?.needsYes) setAsking(true);
      else {
        setError(body?.error ?? fallback);
        await load();
      }
      return null;
    }
    return res.json() as Promise<{ job?: VersionsJob; revision?: number; running?: boolean; names?: string[]; designId?: string }>;
  };

  /** Step one: the directions are named from the request and shown, so the person can change them before any version is made. */
  const chooseDirections = async () => {
    if (!request.trim()) {
      setError('Say what to make, then try again.');
      return;
    }
    const out = await send({ action: 'directions', message: request.trim(), count, ...(boardId ? { boardId } : {}), ...chosenModel() }, 'The directions could not be named. Try again.');
    if (out?.names) setPlan({ request: request.trim(), count, names: out.names });
  };

  const setName = (i: number, value: string) => setPlan((p) => (p ? { ...p, names: p.names.map((n, j) => (j === i ? value : n)) } : p));

  /** Step two: the versions are made, after the person has seen the directions (and said yes to a paid model). */
  const start = async (paidYes = false) => {
    if (!plan) return;
    setAsking(false);
    setNotice(null);
    const out = await send({ action: 'start', message: plan.request, count: plan.count, names: plan.names, ...(boardId ? { boardId } : {}), ...(paidYes ? { paidYes: true } : {}), ...chosenModel() }, 'The versions could not be started.');
    if (out?.job) {
      setPlan(null);
      setState({ job: out.job, running: true });
    }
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

  const keepBoth = async (n: number, name: string) => {
    const out = await send({ action: 'keep-both', n }, 'Keep both did not happen.');
    if (out) {
      setNotice(`"${name}" is a design of its own now. It is on the start page.`);
      await load();
    }
  };

  /** A way out: the versions go for good. Make more also starts the same request again, with the same number. */
  const discard = async (again: boolean) => {
    const job = state.job;
    const out = await send({ action: 'discard' }, 'The versions could not be discarded.');
    if (!out) return;
    setState({ job: null, running: false });
    setPlan(null);
    if (again && job) {
      setRequest(job.request);
      setCount(Math.min(6, Math.max(2, job.versions.length)));
    }
    setNotice(again ? null : 'The versions were discarded. Nothing was changed.');
  };

  const job = state.job;
  const measured = job ? job.versions.filter((v) => v.ms !== undefined).map((v) => v.ms!) : [];
  const kept = job?.state === 'kept';
  const finished = job ? job.versions.filter((v) => v.status === 'done') : [];
  const showForm = (!job || kept) && !plan;
  const allStuck = job ? job.versions.every((v) => v.status === 'failed' || v.status === 'same' || v.status === 'stopped' || v.status === 'waiting') : false;

  const moveScreen = (by: number) => setStep((s) => (boards.length === 0 ? 0 : (s + by + boards.length) % boards.length));

  return (
    <section role="dialog" aria-modal="true" aria-labelledby={titleId} className="grid max-h-full w-full gap-4 overflow-auto rounded-xl border border-ink-700 bg-ink-900 p-5 text-ink-100">
      <div className="flex items-center justify-between gap-3">
        <h2 id={titleId} className="text-base font-semibold">Versions</h2>
        <button type="button" onClick={onClose} aria-label="Close versions" className={BUTTON}>Close</button>
      </div>

      {error ? <p role="alert" className="text-sm text-red-300">{error}</p> : null}
      {notice ? <p role="status" className="text-sm text-ink-300">{notice}</p> : null}

      {showForm ? (
        <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); void chooseDirections(); }}>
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
          <button type="submit" disabled={busy || state.running} className={PRIMARY}>Choose directions</button>
        </form>
      ) : null}

      {plan ? (
        <div className="grid gap-3">
          <p className="text-sm text-ink-300">{startWords(plan.count, measured)}. Change a direction if you like.</p>
          <ol className="grid gap-2" aria-label="Directions">
            {plan.names.map((name, i) => (
              <li key={i} className="grid gap-1">
                <label htmlFor={`${requestId}-dir-${i}`} className="text-xs text-ink-300">Direction {i + 1}</label>
                <input id={`${requestId}-dir-${i}`} value={name} maxLength={40} onChange={(e) => setName(i, e.target.value)} className="min-h-11 rounded-md border border-ink-700 bg-ink-950 px-2 text-sm text-ink-100" />
              </li>
            ))}
          </ol>
          {asking ? (
            <div className="grid gap-2 rounded-lg border border-accent p-3 text-sm">
              <p>This uses a paid model. Each version is a full run of the design model, and the provider bills each one. Make them?</p>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => void start(true)} disabled={busy} className={PRIMARY}>Yes, make {plan.count} versions</button>
                <button type="button" onClick={() => { setAsking(false); setPlan(null); }} className={BUTTON}>No, not now</button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => void start(false)} disabled={busy} className={PRIMARY}>Make {plan.count} versions</button>
              <button type="button" onClick={() => setPlan(null)} className={BUTTON}>Back</button>
            </div>
          )}
        </div>
      ) : null}

      {job && !kept && !plan ? (
        <div className="grid gap-3">
          {job.note ? <p role="status" className="text-sm text-amber-200">{job.note}</p> : null}
          <ul className="grid gap-2" aria-label="The versions">
            {job.versions.map((v) => {
              const actions = versionActions(v, false);
              return (
                <li key={v.n} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-ink-700 px-3 py-2 text-sm">
                  <span className="min-w-0 break-words">
                    <span className="font-medium">{v.name}</span>
                    <span className="ml-2 text-ink-300">{statusWord(v.status)}</span>
                  </span>
                  <span className="flex flex-wrap gap-2">
                    {actions.keep ? <button type="button" onClick={() => void keep(v.n)} disabled={busy} className={PRIMARY}>Keep {v.name}</button> : null}
                    {actions.keep ? <button type="button" onClick={() => void keepBoth(v.n, v.name)} disabled={busy} className={BUTTON}>Keep both: {v.name}</button> : null}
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
            {!state.running ? <button type="button" onClick={() => void discard(false)} disabled={busy} className={BUTTON}>Discard these</button> : null}
            {!state.running && allStuck ? <button type="button" onClick={() => void discard(true)} disabled={busy} className={BUTTON}>Make more</button> : null}
          </div>
        </div>
      ) : null}

      {job && compare && board ? (
        <div className="grid gap-3" onKeyDown={(e) => { if (e.key === 'ArrowRight') moveScreen(1); if (e.key === 'ArrowLeft') moveScreen(-1); }}>
          {scope === 'design' && boards.length > 1 ? (
            <div className="flex items-center justify-between gap-2 text-sm" role="group" aria-label="Screens">
              <button type="button" onClick={() => moveScreen(-1)} aria-label="Previous screen" className={BUTTON}>←</button>
              <span aria-live="polite">{board.name} ({(boards.indexOf(board) + 1)} of {boards.length})</span>
              <button type="button" onClick={() => moveScreen(1)} aria-label="Next screen" className={BUTTON}>→</button>
            </div>
          ) : null}
          <div className="grid gap-3 md:grid-cols-3" aria-label="Side by side">
            {[0, ...finished.map((v) => v.n)].map((n) => (
              <Preview key={`${n}-${board.id}`} designId={designId} n={n} board={board} label={n === 0 ? 'Now' : job.versions.find((v) => v.n === n)?.name ?? ''} />
            ))}
          </div>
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
