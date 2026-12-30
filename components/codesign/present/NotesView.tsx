'use client';

import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { previewDocument } from '@/lib/codesign/preview';
import type { Design } from '@/lib/codesign/types';
import { progressText, stepIndex } from './presentModel';

const BUTTON = 'inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-lg border border-ink-700 px-3 text-sm text-ink-100 hover:bg-ink-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-40';

function Thumb({ design, boardId, label, assets }: { design: Design; boardId: string | undefined; label: string; assets: Record<string, string> }) {
  const board = design.boards.find((b) => b.id === boardId);
  const doc = useMemo(() => (board ? previewDocument(design, board.id, { assets }) : ''), [design, board, assets]);
  if (!board) return <div className="grid aspect-video place-items-center rounded-lg border border-dashed border-ink-700 text-sm text-ink-500">{label}: end of the show</div>;
  const scale = 0.3;
  return (
    <figure className="grid gap-1">
      <figcaption className="text-xs text-ink-400">{label}</figcaption>
      <div className="overflow-hidden rounded-lg border border-ink-700 bg-white" style={{ width: board.w * scale, height: board.h * scale }}>
        <div style={{ width: board.w, height: board.h, transform: `scale(${scale})`, transformOrigin: 'top left' }}>
          <iframe title={`${label}: ${board.name}`} srcDoc={doc} sandbox="allow-scripts" tabIndex={-1} className="block border-0" style={{ width: board.w, height: board.h }} />
        </div>
      </div>
    </figure>
  );
}

/** The speaker's window: the current board, the next one, the notes, a clock and the time since the show began. */
export function NotesView({ design, assets }: { design: Design; assets: Record<string, string> }) {
  const boards = design.boards;
  const [index, setIndex] = useState(0);
  const [clock, setClock] = useState<{ now: Date; started: number } | null>(null);
  const channel = useRef<BroadcastChannel | null>(null);

  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const ch = new BroadcastChannel(`codesign-present-${design.id}`);
    channel.current = ch;
    ch.onmessage = (e: MessageEvent) => {
      const data = e.data as { type?: string; index?: number } | null;
      if (data?.type === 'index' && typeof data.index === 'number') setIndex(data.index);
    };
    ch.postMessage({ type: 'hello' });
    return () => {
      ch.close();
      channel.current = null;
    };
  }, [design.id]);

  // The clock starts when the notes window opens and ticks every second.
  useEffect(() => {
    const started = Date.now();
    const tick = () => setClock({ now: new Date(), started });
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, []);

  const go = (delta: number) => {
    const next = stepIndex(index, boards.length, delta);
    setIndex(next);
    channel.current?.postMessage({ type: 'go', index: next });
  };

  const current = boards[index];
  const minutes = clock ? Math.floor((clock.now.getTime() - clock.started) / 60000) : 0;
  const time = clock ? clock.now.toLocaleTimeString('en-AU', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '';

  return (
    <main aria-label="Speaker notes" className="grid min-h-screen gap-4 bg-ink-950 p-4 text-ink-100 md:grid-cols-[1fr_auto] md:p-6">
      <section className="grid content-start gap-4">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-base font-semibold">{design.title}</h1>
          <p className="text-sm tabular-nums text-ink-300" aria-live="off">{time} · {minutes} min in · {progressText(index, boards.length)}</p>
        </header>
        <Thumb design={design} boardId={current?.id} label="Now" assets={assets} />
        <div className="flex items-center gap-2">
          <button type="button" className={BUTTON} onClick={() => go(-1)} disabled={index <= 0} aria-label="Previous board"><ChevronLeft size={18} strokeWidth={1.8} aria-hidden /></button>
          <button type="button" className={BUTTON} onClick={() => go(1)} disabled={index >= boards.length - 1} aria-label="Next board"><ChevronRight size={18} strokeWidth={1.8} aria-hidden /></button>
        </div>
      </section>
      <aside className="grid content-start gap-4 md:w-80">
        <Thumb design={design} boardId={boards[index + 1]?.id} label="Next" assets={assets} />
        <section aria-label="Notes for this board" className="grid gap-2">
          <h2 className="text-sm font-medium text-ink-300">Notes</h2>
          <p className="min-h-32 whitespace-pre-wrap rounded-lg border border-ink-800 p-3 text-base leading-7 text-ink-100">{current?.notes?.trim() || 'No notes for this board. Add them in the editor.'}</p>
        </section>
      </aside>
    </main>
  );
}
