'use client';

/**
 * History: every change in plain words, with who made it. Looking at an earlier point changes nothing: the board is drawn
 * as it was beside the board as it is now. Going back is one new step, which can itself be taken back. A point can be
 * named as a version and compared later.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { VERSION_NAME_MAX, type Board, type Design, type DesignOp, type HistoryEntry, type Version } from '@/lib/codesign/types';
import { previewDocument } from '@/lib/codesign/preview';
import { agoText, designBefore, goBackOps, groupHistory } from '@/lib/codesign/panels/history';
import { CONTROL } from './fields';

export interface HistoryPanelProps {
  design: Design;
  boardId: string | null;
  apply: (ops: DesignOp[], label: string) => void;
}

const BUTTON = 'min-h-11 rounded-md border border-ink-700 px-3 text-sm text-ink-200 hover:bg-ink-800 focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50 md:min-h-9';
/** Each board is drawn at a fifth of its size, so the whole board fits the panel's width. */
const SCALE = 0.2;

export function HistoryPanel({ design, boardId, apply }: HistoryPanelProps) {
  const [entries, setEntries] = useState<HistoryEntry[] | null>(null);
  const [versions, setVersions] = useState<Version[]>([]);
  const [look, setLook] = useState<number | null>(null);
  const [name, setName] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [compare, setCompare] = useState<number | null>(null);
  // The clock for "3 min ago": set after the first paint and refreshed every 30 seconds, so the words stay true.
  const [now, setNow] = useState(0);
  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  const lookRef = useRef<HTMLDivElement>(null);

  // Opening a step scrolls its before and after into view: the list is long and the step is often far down it.
  useEffect(() => {
    if (look !== null) lookRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [look]);

  // Read again whenever the design moves on, so the list is never behind.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [h, v] = await Promise.all([
        fetch(`/api/codesign/${design.id}/history`).then((r) => r.json()).catch(() => ({ entries: [] })),
        fetch(`/api/codesign/${design.id}/versions`).then((r) => r.json()).catch(() => ({ versions: [] })),
      ]);
      if (cancelled) return;
      setEntries(h.entries ?? []);
      setVersions(v.versions ?? []);
    })();
    return () => { cancelled = true; };
  }, [design.id, design.revision]);

  const steps = useMemo(() => (entries ? groupHistory(entries) : []), [entries]);
  // A take-back is shown on the row it took back ("taken back"), not as a row of its own.
  const rows = useMemo(() => steps.filter((s) => !(s.reverts !== undefined && steps.some((t) => t !== s && t.revisions.includes(s.reverts!)))), [steps]);
  const board: Board | undefined = design.boards.find((b) => b.id === boardId) ?? design.boards[0];

  /** Goes back to a step in one click: the same change as Go back to this point in a look, made without opening it. */
  const goBackTo = (revision: number, label: string) => {
    if (!entries) return;
    const plan = goBackOps(design, entries, revision);
    if (!plan.ok) return setMessage(plan.detail);
    apply(plan.ops, `Went back to ${label}`);
    setMessage(null);
  };

  const lookAt = (revision: number) => {
    setMessage(null);
    setLook(revision);
  };

  if (entries === null) return <section aria-label="History" className="p-3 text-sm text-ink-300"><p role="status">Reading the history…</p></section>;

  const past = look !== null && entries ? designBefore(design, entries, look) : null;
  const pastStep = look !== null ? steps.find((s) => s.revisions.includes(look)) ?? null : null;
  const comparePast = compare !== null && entries ? designBefore(design, entries, compare) : null;

  const nameVersion = async () => {
    const text = name.trim();
    if (!text) return setMessage('Give the version a name first.');
    const res = await fetch(`/api/codesign/${design.id}/versions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: text }) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return setMessage(body.error ?? 'The version could not be named.');
    setName('');
    setMessage(`Named the version ${text}.`);
    setVersions((v) => [...v, body.version]);
  };

  const goBack = () => {
    if (look === null || !entries) return;
    const plan = goBackOps(design, entries, look);
    if (!plan.ok) return setMessage(plan.detail);
    apply(plan.ops, `Went back to ${pastStep?.label ?? 'an earlier point'}`);
    setLook(null);
    setMessage(null);
  };

  return (
    <section aria-label="History" className="space-y-4 p-3 text-sm text-ink-100">
      <div role="status" aria-live="polite" className="text-xs text-ink-400">{message ?? (rows.length ? `${rows.length} ${rows.length === 1 ? 'step' : 'steps'}` : 'No changes yet.')}</div>

      {look !== null && past && past.ok && board ? (
        <div ref={lookRef} className="space-y-2 rounded-md border border-accent p-2">
          <p className="text-xs text-ink-300">Looking at the design after <span className="text-ink-100">{pastStep?.label ?? 'the start'}</span>. Nothing has changed.</p>
          <div className="grid gap-3">
            <Preview title="Then" design={past.design} board={board} />
            <Preview title="Now" design={design} board={board} />
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={goBack} className={BUTTON}>Go back to this point</button>
            <button type="button" onClick={() => setLook(null)} className={BUTTON}>Close</button>
          </div>
        </div>
      ) : null}
      {look !== null && past && !past.ok ? <p role="alert" className="text-xs text-warn">{past.detail}</p> : null}

      <div className="space-y-2">
        <label htmlFor="version-name" className="text-xs text-ink-400">Name this point</label>
        <div className="flex gap-2">
          <input id="version-name" value={name} maxLength={VERSION_NAME_MAX} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void nameVersion(); }} placeholder="Version name" className={CONTROL} />
          <button type="button" onClick={nameVersion} className={BUTTON}>Name</button>
        </div>
        {versions.length ? (
          <ul className="space-y-1" aria-label="Named versions">
            {versions.map((v) => (
              <li key={v.id} className="flex items-center justify-between gap-2 rounded-md border border-ink-800 px-2 py-1">
                <span className="min-w-0 truncate">{v.name}</span>
                <button type="button" onClick={() => setCompare(compare === v.revision ? null : v.revision)} aria-pressed={compare === v.revision} className="min-h-9 rounded-md px-2 text-accent hover:bg-ink-800 md:min-h-7">Compare</button>
              </li>
            ))}
          </ul>
        ) : null}
        {comparePast && comparePast.ok && board && compare !== null ? (
          <div role="group" className="grid gap-3" aria-label="Compare with a named version">
            <Preview title="Named version" design={comparePast.design} board={board} />
            <Preview title="Now" design={design} board={board} />
          </div>
        ) : null}
      </div>

      <ol className="space-y-2" aria-label="Steps">
        {rows.map((s) => (
          <li key={s.id} className={`rounded-md px-2 py-2 ${look === s.id ? 'bg-ink-800' : ''}`}>
            <div className="flex gap-2">
              {board && entries ? <StepThumb design={design} entries={entries} revision={s.id} board={board} /> : null}
              <div className="min-w-0 flex-1">
                <p className={`line-clamp-2 break-words text-sm leading-snug ${s.undone ? 'text-ink-500 line-through' : 'text-ink-100'}`} title={s.label}>{s.label}</p>
                <p className="text-xs text-ink-400">
                  {s.who} · {agoText(s.at, now || s.at)}
                  {s.count > 1 ? ` · ${s.count} changes` : ''}
                  {s.undone ? ' · taken back' : ''}
                </p>
              </div>
            </div>
            <div className="mt-1 flex gap-3 pl-[60px] text-xs">
              <button type="button" onClick={() => lookAt(s.id)} aria-label={`Look at the design after ${s.label}`} className="min-h-9 rounded-md px-1 text-accent hover:bg-ink-800 focus-visible:outline-2 focus-visible:outline-accent md:min-h-7">Look</button>
              <button type="button" onClick={() => goBackTo(s.id, s.label)} aria-label={`Go back to this: ${s.label}`} className="min-h-9 rounded-md px-1 text-accent hover:bg-ink-800 focus-visible:outline-2 focus-visible:outline-accent md:min-h-7">Go back to this</button>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** A board as it was drawn, scaled down. Read-only: the preview runs no change and sends none. */
function Preview({ title, design, board }: { title: string; design: Design; board: Board }) {
  const doc = useMemo(() => previewDocument(design, board.id), [design, board.id]);
  return (
    <figure className="min-w-0 space-y-1">
      <figcaption className="text-xs text-ink-400">{title}</figcaption>
      <div className="overflow-hidden rounded-md border border-ink-800 bg-white" style={{ width: board.w * SCALE, maxWidth: '100%', height: board.h * SCALE }}>
        <iframe
          title={`${title} of ${board.name}`}
          sandbox="allow-scripts"
          srcDoc={doc}
          tabIndex={-1}
          className="pointer-events-none origin-top-left border-0"
          style={{ width: board.w, height: board.h, transform: `scale(${SCALE})` }}
        />
      </div>
    </figure>
  );
}

/** A tiny picture of the board as it was after a step. Drawn only when it comes into view, so a long list stays light. */
function StepThumb({ design, entries, revision, board }: { design: Design; entries: HistoryEntry[]; revision: number; board: Board }) {
  const ref = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (seen || !ref.current) return;
    const io = new IntersectionObserver((es) => {
      if (es.some((e) => e.isIntersecting)) {
        setSeen(true);
        io.disconnect();
      }
    }, { rootMargin: '120px' });
    io.observe(ref.current);
    return () => io.disconnect();
  }, [seen]);
  const doc = useMemo(() => {
    if (!seen) return null;
    const past = designBefore(design, entries, revision);
    return past.ok ? previewDocument(past.design, board.id) : null;
  }, [seen, design, entries, revision, board.id]);
  return (
    <div ref={ref} aria-hidden className="shrink-0 overflow-hidden rounded-sm border border-ink-800 bg-white" style={{ width: 52, height: Math.round(board.h * (52 / board.w)) }}>
      {doc ? <iframe title="" tabIndex={-1} sandbox="allow-scripts" srcDoc={doc} className="pointer-events-none origin-top-left border-0" style={{ width: board.w, height: board.h, transform: `scale(${52 / board.w})` }} /> : null}
    </div>
  );
}
