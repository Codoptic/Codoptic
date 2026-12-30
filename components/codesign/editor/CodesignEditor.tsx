'use client';

import Link from 'next/link';
import { ArrowLeft, Maximize2, Minus, Plus, Redo2, StickyNote, Undo2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Tooltip } from '@/components/ui';
import type { DesignOp } from '@/lib/codesign/types';
import { useDesign, type Sync } from '../client/useDesign';
import { newRequestId } from '../client/planChange';
import { pageBounds } from '../canvas/visible';
import { fitRect, MAX_ZOOM, MIN_ZOOM, zoomAt, zoomTo, type View } from '../canvas/viewport';
import { Canvas } from './Canvas';
import { actionFor } from './shortcuts';

const SYNC_TEXT: Record<Sync, string> = {
  loading: 'Opening…',
  ready: 'Saved on this Mac',
  saving: 'Saving…',
  offline: 'Offline. Changes wait here and are sent when the connection returns.',
  missing: 'This design is gone.',
};

const BUTTON = 'inline-flex h-8 min-w-8 items-center justify-center gap-1.5 rounded-md px-2 text-sm text-ink-300 hover:bg-ink-800 hover:text-ink-100 disabled:opacity-40';

export function CodesignEditor({ id }: { id: string }) {
  const { design, sync, notice, clearNotice, act, undo, redo } = useDesign(id);
  const [pageId, setPageId] = useState<string | null>(null);
  const [view, setView] = useState<View>({ x: 0, y: 0, zoom: 1 });
  const [size, setSize] = useState({ w: 800, h: 600 });
  const [measured, setMeasured] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [panHeld, setPanHeld] = useState(false);
  const [fitted, setFitted] = useState(false);

  const page = pageId ?? design?.pages[0]?.id ?? null;

  // Stable, and only changes the size when it really changed, so the canvas does not measure in a loop.
  const onSize = useCallback((s: { w: number; h: number }) => {
    setSize((cur) => (cur.w === s.w && cur.h === s.h ? cur : s));
    setMeasured(true);
  }, []);

  const fit = useCallback(() => {
    if (!design || !page) return;
    const bounds = pageBounds(design.boards.filter((b) => b.page === page));
    if (bounds) setView(fitRect(bounds, size, 80));
  }, [design, page, size]);

  // Fit once, after the canvas has measured itself, so the person sees the boards at a size that fits.
  useEffect(() => {
    if (design && measured && !fitted) {
      setFitted(true);
      fit();
    }
  }, [design, measured, fitted, fit]);

  const addNote = () => {
    if (!design || !page) return;
    const at = { x: Math.round(-view.x + size.w / view.zoom / 2 - 90), y: Math.round(-view.y + size.h / view.zoom / 2 - 60) };
    act([{ op: 'note.put', note: { id: newRequestId().slice(0, 12), page, kind: 'sticky', x: at.x, y: at.y, w: 180, h: 120, text: 'Note', colour: 'yellow' } }], 'Added a note');
  };

  const addPage = () => {
    if (!design) return;
    const name = `Page ${design.pages.length + 1}`;
    const pageIdNew = newRequestId().slice(0, 12);
    act([{ op: 'page.put', page: { id: pageIdNew, name } }], `Added ${name}`);
    setPageId(pageIdNew);
  };

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inField = Boolean(target?.closest('input, textarea, select, [contenteditable="true"]'));
      const action = actionFor({ key: e.key, metaKey: e.metaKey, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, inField });
      if (!action) return;
      if (action === 'undo' || action === 'redo') {
        e.preventDefault();
        if (action === 'undo') undo();
        else redo();
      } else if (action === 'fit') {
        e.preventDefault();
        fit();
      } else if (action === 'actual') {
        e.preventDefault();
        setView((v) => zoomTo(v, size, 1));
      } else if (action === 'zoom-in') {
        setView((v) => zoomAt(v, { x: size.w / 2, y: size.h / 2 }, 1.25));
      } else if (action === 'zoom-out') {
        setView((v) => zoomAt(v, { x: size.w / 2, y: size.h / 2 }, 0.8));
      } else if (action === 'pan-hold') {
        if (!inField) {
          e.preventDefault();
          setPanHeld(true);
        }
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.key === ' ') setPanHeld(false);
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  }, [fit, redo, size, undo]);

  if (sync === 'missing') {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="text-base text-ink-100">{SYNC_TEXT.missing}</p>
        <Link href="/codesign" className="text-sm text-accent hover:underline">Back to Design</Link>
      </div>
    );
  }
  if (!design || !page) {
    return <div className="flex flex-1 items-center justify-center text-sm text-ink-400" role="status">{SYNC_TEXT.loading}</div>;
  }

  const zoomPercent = Math.round(view.zoom * 100);
  return (
    <section aria-label={design.title} className="flex min-h-0 flex-1 flex-col">
      <header className="flex flex-wrap items-center gap-2 border-b border-ink-800 px-3 py-2">
        <Tooltip text="All designs">
          <Link href="/codesign" aria-label="All designs" className={BUTTON}><ArrowLeft size={16} strokeWidth={1.8} aria-hidden /></Link>
        </Tooltip>
        <h1 className="min-w-0 truncate text-sm font-semibold text-ink-100">{design.title}</h1>
        <nav aria-label="Pages" className="flex min-w-0 items-center gap-1 overflow-x-auto">
          {design.pages.map((p) => (
            <button key={p.id} type="button" aria-pressed={p.id === page} onClick={() => { setPageId(p.id); setFitted(false); }} className={`${BUTTON} ${p.id === page ? 'bg-ink-800 text-ink-100' : ''}`}>
              {p.name}
            </button>
          ))}
          <Tooltip text="Add a page">
            <button type="button" onClick={addPage} className={BUTTON} aria-label="Add a page">+</button>
          </Tooltip>
        </nav>
        <div className="ml-auto flex items-center gap-1">
          <Tooltip text="Take back" shortcut="⌘Z">
            <button type="button" onClick={undo} aria-label="Take back" className={BUTTON}><Undo2 size={16} strokeWidth={1.8} aria-hidden /></button>
          </Tooltip>
          <Tooltip text="Put back" shortcut="⇧⌘Z">
            <button type="button" onClick={redo} aria-label="Put back" className={BUTTON}><Redo2 size={16} strokeWidth={1.8} aria-hidden /></button>
          </Tooltip>
          <Tooltip text="Add a sticky note">
            <button type="button" onClick={addNote} className={BUTTON}><StickyNote size={16} strokeWidth={1.8} aria-hidden />Note</button>
          </Tooltip>
          <Tooltip text="Zoom out" shortcut="-">
            <button type="button" onClick={() => setView((v) => zoomAt(v, { x: size.w / 2, y: size.h / 2 }, 0.8))} aria-label="Zoom out" disabled={view.zoom <= MIN_ZOOM} className={BUTTON}><Minus size={16} strokeWidth={1.8} aria-hidden /></button>
          </Tooltip>
          <span className="w-12 text-center text-xs tabular-nums text-ink-300" aria-live="polite">{zoomPercent}%</span>
          <Tooltip text="Zoom in" shortcut="+">
            <button type="button" onClick={() => setView((v) => zoomAt(v, { x: size.w / 2, y: size.h / 2 }, 1.25))} aria-label="Zoom in" disabled={view.zoom >= MAX_ZOOM} className={BUTTON}><Plus size={16} strokeWidth={1.8} aria-hidden /></button>
          </Tooltip>
          <Tooltip text="Fit the page" shortcut="⇧1">
            <button type="button" onClick={fit} className={BUTTON}><Maximize2 size={16} strokeWidth={1.8} aria-hidden />Fit</button>
          </Tooltip>
          <Tooltip text="100 per cent" shortcut="⇧0">
            <button type="button" onClick={() => setView((v) => zoomTo(v, size, 1))} className={BUTTON}>100%</button>
          </Tooltip>
        </div>
      </header>
      {notice ? (
        <div role="alert" className="flex items-center justify-between gap-3 border-b border-ink-800 bg-ink-900 px-3 py-2 text-sm text-ink-100">
          <span>{notice}</span>
          <button type="button" onClick={clearNotice} className="text-ink-400 hover:text-ink-100">Dismiss</button>
        </div>
      ) : null}
      <Canvas
        design={design}
        pageId={page}
        view={view}
        onView={setView}
        selected={selected}
        onSelect={(ids, shift) => setSelected((cur) => (shift ? [...cur.filter((i) => !ids.includes(i)), ...ids.filter((i) => !cur.includes(i))] : ids))}
        onAct={(ops: DesignOp[], label) => act(ops, label)}
        panHeld={panHeld}
        onSize={onSize}
      />
      <footer className="flex items-center justify-between border-t border-ink-800 px-3 py-1 text-xs text-ink-400">
        <span role="status">{SYNC_TEXT[sync]}</span>
        <span>{design.boards.filter((b) => b.page === page).length} boards</span>
      </footer>
    </section>
  );
}
