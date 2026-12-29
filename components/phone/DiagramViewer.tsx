'use client';

import { ChevronRight, Maximize, Minus, Plus, RotateCw } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Dialog, IconButton } from '@/components/ui';
import type { DiagramPicture, PhoneDiagram } from '@/lib/remote/types';
import { ago, useNow } from './parts';

const get = <T,>(path: string): Promise<T | null> => fetch(path).then((answer) => (answer.ok ? (answer.json() as Promise<T>) : null), () => null);

/** Saved diagrams, to look at. Editing stays on the Mac. */
export function Diagrams() {
  const now = useNow();
  const [list, setList] = useState<PhoneDiagram[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState<PhoneDiagram | null>(null);
  const load = useCallback(() => {
    setFailed(false);
    return get<{ diagrams: PhoneDiagram[] }>('/api/phone/diagrams').then((value) => (value ? setList(value.diagrams) : setFailed(true)));
  }, []);
  useEffect(() => void load(), [load]);
  return (
    <section aria-labelledby="diagrams" className="space-y-2">
      <h2 id="diagrams" className="text-base font-semibold text-ink-100">Diagrams</h2>
      {failed && <p role="alert" className="flex flex-wrap items-center gap-x-3 text-sm text-danger">Your diagrams could not be loaded.<IconButton icon={RotateCw} className="!h-11 !w-11" tone="warn" label="Try again" tip="Load the diagrams again" onClick={() => void load()} /></p>}
      {list?.length === 0 && <p className="text-sm leading-5 text-ink-300">None yet. Diagrams you save on your Mac show here once Codoptic has been open there for a moment.</p>}
      {list && list.length > 0 && (
        <ul className="divide-y divide-ink-700">
          {list.map((item) => (
            <li key={item.id}>
              <button type="button" onClick={() => setOpen(item)} className="flex min-h-14 w-full items-center gap-3 py-2 text-left active:bg-ink-900">
                <span className="min-w-0 flex-1"><span className="line-clamp-2 break-words text-base leading-[22px] text-ink-100">{item.name}</span><span className="text-[13px] text-ink-400">{item.pages.length > 1 ? `${item.pages.length} pages, ` : ''}{ago(item.createdAt, now)}</span></span>
                <ChevronRight size={18} aria-hidden className="shrink-0 text-ink-500" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {open && <Viewer diagram={open} onClose={() => setOpen(null)} />}
    </section>
  );
}

const MAX_ZOOM = 6;

function Viewer({ diagram, onClose }: { diagram: PhoneDiagram; onClose: () => void }) {
  const [page, setPage] = useState(0);
  const [picture, setPicture] = useState<DiagramPicture | null>(null);
  // Counted up by "Try again", so the same page is asked for once more.
  const [tries, setTries] = useState(0);
  useEffect(() => {
    let current = true;
    setPicture(null);
    void get<DiagramPicture>(`/api/phone/diagrams?id=${encodeURIComponent(diagram.id)}&page=${page}`).then((value) => current && setPicture(value ?? { problem: 'The diagram could not be loaded.' }));
    return () => { current = false; };
  }, [diagram.id, page, tries]);
  return (
    <Dialog title={diagram.name} onClose={onClose} width={960}>
      {diagram.pages.length > 1 && (
        <select aria-label="Page" value={page} onChange={(event) => setPage(Number(event.target.value))} className="mb-3 min-h-11 w-full rounded-xl border border-ink-600 bg-ink-950 px-3 text-base text-ink-100">
          {diagram.pages.map((name, index) => <option key={index} value={index}>{name}</option>)}
        </select>
      )}
      {!picture ? <div role="status" aria-label="Drawing the diagram" className="h-[60dvh] rounded-xl bg-ink-850 motion-safe:animate-pulse" /> : 'svg' in picture ? <Zoomable key={page} picture={picture} name={diagram.name} /> : <div role="alert" className="space-y-3 py-6"><p className="text-base leading-6 text-ink-200">{picture.problem}</p><IconButton icon={RotateCw} className="!h-11 !w-11" tone="warn" label="Try again" tip="Draw the diagram again" onClick={() => { setPicture(null); setTries(tries + 1); }} /></div>}
    </Dialog>
  );
}

/** Drag to move, pinch or press to zoom. It widens the picture instead of scaling it, so letters stay sharp. */
function Zoomable({ picture, name }: { picture: { svg: string; width: number; height: number }; name: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  const [src] = useState(() => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(picture.svg)}`);
  /** The point that stays under the fingers, as a share of the picture, and where in the box it is. */
  const [least, setLeast] = useState(1);
  const hold = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const to = useCallback((next: number, at?: { x: number; y: number }) => {
    const el = box.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    // Small enough to see all of a tall picture, never smaller.
    const smallest = Math.min(1, el.clientHeight / (el.clientWidth * (picture.height / picture.width)));
    setLeast(smallest);
    const left = at ? at.x - rect.left : rect.width / 2;
    const top = at ? at.y - rect.top : rect.height / 2;
    hold.current = { x: (el.scrollLeft + left) / el.scrollWidth, y: (el.scrollTop + top) / el.scrollHeight, left, top };
    setZoom(Math.min(MAX_ZOOM, Math.max(smallest, next)));
  }, [picture.height, picture.width]);
  useLayoutEffect(() => {
    const el = box.current;
    const held = hold.current;
    if (!el || !held) return;
    el.scrollLeft = held.x * el.scrollWidth - held.left;
    el.scrollTop = held.y * el.scrollHeight - held.top;
  }, [zoom]);
  const now = useRef(zoom);
  useLayoutEffect(() => {
    now.current = zoom;
  }, [zoom]);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    let from: { apart: number; zoom: number } | null = null;
    const apart = ([a, b]: TouchList) => Math.hypot(a!.clientX - b!.clientX, a!.clientY - b!.clientY);
    const start = (event: TouchEvent) => { from = event.touches.length === 2 ? { apart: apart(event.touches), zoom: now.current } : null; };
    const move = (event: TouchEvent) => {
      if (!from || event.touches.length !== 2) return;
      event.preventDefault();
      const [a, b] = event.touches;
      to(from.zoom * (apart(event.touches) / Math.max(1, from.apart)), { x: (a!.clientX + b!.clientX) / 2, y: (a!.clientY + b!.clientY) / 2 });
    };
    el.addEventListener('touchstart', start, { passive: true });
    el.addEventListener('touchmove', move, { passive: false });
    return () => {
      el.removeEventListener('touchstart', start);
      el.removeEventListener('touchmove', move);
    };
  }, [to]);
  return (
    <div className="relative">
      <div ref={box} tabIndex={0} role="group" aria-label={`${name}, drag to move`} className="h-[62dvh] touch-pan-x touch-pan-y overflow-auto overscroll-contain rounded-xl border border-ink-700 bg-[#07090c]">
        <div className="mx-auto flex min-h-full items-center" style={{ width: `${zoom * 100}%` }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={src} alt={`Diagram: ${name}`} width={picture.width} height={picture.height} draggable={false} className="block h-auto w-full max-w-none" />
        </div>
      </div>
      <div className="absolute bottom-3 right-3 flex gap-1 rounded-xl border border-ink-600 bg-ink-900 p-0.5">
        <IconButton icon={Minus} label="Zoom out" className="!h-11 !w-11" disabled={zoom < 1 && zoom <= least} onClick={() => to(zoom / 1.5)} />
        <IconButton icon={Maximize} label="Show all of it" className="!h-11 !w-11" onClick={() => to(0)} />
        <IconButton icon={Plus} label="Zoom in" className="!h-11 !w-11" disabled={zoom >= MAX_ZOOM} onClick={() => to(zoom * 1.5)} />
      </div>
    </div>
  );
}
