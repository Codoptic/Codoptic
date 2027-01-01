'use client';

import { ChevronLeft, ChevronRight, Maximize2, MonitorSmartphone, StickyNote, X } from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { previewDocument } from '@/lib/codesign/preview';
import { reflowCss } from '@/lib/codesign/export/reflow';
import { openFrameLink, type FrameLink } from '../editor/framePort';
import type { Board, Design } from '@/lib/codesign/types';
import { boardNamed } from './presentModel';
import {
  DEVICE_FRAME_MAX_W,
  PRESENT_WIDTHS,
  BAR_ZONE,
  clickCommand,
  fitScale,
  fluidDesign,
  goBack,
  keyCommand,
  progressText,
  safeHref,
  stepIndex,
  visit,
  type PresentMode,
} from './presentModel';

const BEZEL = 24;
/** The stage is dark in both themes, so a white slide always has a dark edge round it. */
const BUTTON = 'inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-lg px-3 text-sm text-[#eceef2] hover:bg-white/15 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#7aa2ff] disabled:opacity-40';

/** The presentation of a design: slides with keys and clicks, a prototype that follows its links, or a web page at three widths. Escape always leaves. */


export function PresentStage({ design, mode, assets, onExit }: { design: Design; mode: PresentMode; assets: Record<string, string>; onExit: () => void }) {
  const boards = design.boards;
  const [index, setIndex] = useState(0);
  const [boardId, setBoardId] = useState(boards[0]?.id ?? '');
  const [history, setHistory] = useState<string[]>([]);
  const [widthId, setWidthId] = useState<string>('desktop');
  const [, setStates] = useState<Record<string, string>>(() => ({ ...design.states }));
  const [box, setBox] = useState({ w: 0, h: 0 });
  // The bars fade after two seconds without movement, a key or a focus, and come back on any of them.
  const [awake, setAwake] = useState(true);
  const [focusWithin, setFocusWithin] = useState(false);
  const idleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Focus can leave a removed control without a blur event, so the idle check asks where focus really is.
  const idle = useCallback(() => {
    setFocusWithin(Boolean(document.activeElement?.closest('[data-present-stage]')));
    setAwake(false);
  }, []);
  const wake = useCallback(() => {
    setAwake(true);
    if (idleTimer.current) clearTimeout(idleTimer.current);
    idleTimer.current = setTimeout(idle, 2000);
  }, [idle]);
  useEffect(() => {
    idleTimer.current = setTimeout(idle, 2000);
    const onMove = () => wake();
    // A tap counts as movement too, so a phone shows the bars when someone taps the stage.
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerdown', onMove);
    window.addEventListener('keydown', onMove);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerdown', onMove);
      window.removeEventListener('keydown', onMove);
      if (idleTimer.current) clearTimeout(idleTimer.current);
    };
  }, [wake, idle]);
  const barsShown = awake || focusWithin;
  const stage = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const link = useRef<FrameLink | null>(null);
  const channel = useRef<BroadcastChannel | null>(null);
  const liveId = useId();

  // The frame's presses are read against the boards as they are now, not as they were when the frame was made.
  const boardsNow = useRef(boards);
  useEffect(() => {
    boardsNow.current = boards;
  }, [boards]);
  const current: Board | undefined = mode === 'prototype' ? boards.find((b) => b.id === boardId) : boards[index];
  const width = PRESENT_WIDTHS.find((w) => w.id === widthId)?.w ?? 1440;
  const shownW = mode === 'web' ? width : current?.w ?? 1;
  const framed = mode === 'prototype' && shownW <= DEVICE_FRAME_MAX_W;
  const pad = framed ? BEZEL * 2 : 0;
  // A web page fits the width and scrolls inside the frame; slides and screens fit the whole board.
  const scale = mode === 'web' ? Math.min(1, Math.max(1, box.w) / shownW) : fitScale(shownW + pad, (current?.h ?? 1) + pad, Math.max(1, box.w), Math.max(1, box.h));
  // A web page is as tall as the stage shows; the page scrolls inside the frame, so nothing runs under the bars.
  const shownH = mode === 'web' ? Math.max(1, box.h) / scale : current?.h ?? 1;

  // The frame's document changes only when the board does. A named state is sent to the frame, so the view keeps its place.
  const boardKey = current?.id ?? '';
  const srcDoc = useMemo(() => {
    if (!boardKey) return '';
    const html = previewDocument(mode === 'web' ? fluidDesign(design, boardKey) : design, boardKey, { assets });
    // A web page shorter than the frame shows the stage behind it, not a white band. It reflows for a phone width as an export does.
    return mode === 'web' ? html.replace('</head>', `<style>html, body { background: transparent; }${reflowCss('body', fluidDesign(design, boardKey).boards.find((b) => b.id === boardKey)?.root)}</style></head>`) : html;
  }, [design, boardKey, assets, mode]);

  // The box the board fits in, read again when the window changes size.
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const measure = () => setBox({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // The speaker-notes window and this presenter share the slide number. The notes window can also move this one.
  const indexRef = useRef(index);
  useEffect(() => {
    indexRef.current = index;
  }, [index]);
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const ch = new BroadcastChannel(`codesign-present-${design.id}`);
    channel.current = ch;
    ch.onmessage = (e: MessageEvent) => {
      const data = e.data as { type?: string; index?: number } | null;
      if (data?.type === 'hello') ch.postMessage({ type: 'index', index: indexRef.current });
      if (data?.type === 'go' && typeof data.index === 'number') setIndex(stepIndex(data.index, boards.length, 0));
    };
    return () => {
      ch.close();
      channel.current = null;
    };
  }, [design.id, boards.length]);

  useEffect(() => {
    channel.current?.postMessage({ type: 'index', index });
  }, [index]);

  // Prototype: the frame reports presses (go, back, set, open). Play is switched on once the frame answers.
  useEffect(() => {
    if (mode !== 'prototype' || !frame.current) return;
    const el = frame.current;
    const onFrame = (m: { type: string; do?: string; board?: string; state?: string; value?: string; href?: string }) => {
      if (m.type !== 'press') return;
      if (m.do === 'go' && m.board) {
        // A board is named by its id, or by its root's id when a text link points at it. Anything else is not a board.
        const target = boardNamed(boardsNow.current, m.board);
        if (!target) return;
        setHistory((h) => visit(h, boardId, target));
        setBoardId(target);
      } else if (m.do === 'back') {
        setHistory((h) => {
          const back = goBack(h);
          if (back.target) setBoardId(back.target);
          return back.history;
        });
      } else if (m.do === 'set' && m.state && m.value !== undefined) {
        setStates((s) => ({ ...s, [m.state!]: m.value! }));
        link.current?.send({ v: 1, type: 'state', name: m.state, value: m.value });
      } else if (m.do === 'open' && m.href) {
        const href = safeHref(m.href);
        if (href) window.open(href, '_blank', 'noopener,noreferrer');
      }
    };
    const handle = openFrameLink(el, onFrame as never);
    link.current = handle;
    let tries = 0;
    const timer = setInterval(() => {
      if (handle.ready || tries++ > 60) {
        if (handle.ready) handle.send({ v: 1, type: 'play', on: true });
        clearInterval(timer);
      }
    }, 150);
    return () => {
      clearInterval(timer);
      handle.dispose();
      link.current = null;
    };
    // The link is made for the frame that is shown; a new board reloads the frame, which offers the link again.
  }, [mode, boardId]);

  const step = useCallback((delta: number) => {
    if (mode === 'prototype') return;
    setIndex((i) => stepIndex(i, boards.length, delta));
  }, [boards.length, mode]);

  const goto = (to: number | 'first' | 'last') => {
    if (mode === 'prototype') return;
    setIndex(to === 'first' ? 0 : to === 'last' ? Math.max(0, boards.length - 1) : stepIndex(to, boards.length, 0));
  };

  const openNotes = () => {
    window.open(`/codesign/${design.id}/present?view=notes`, `codesign-notes-${design.id}`, 'width=1000,height=640,noopener=false');
  };

  const exit = useCallback(() => {
    if (window.opener) window.close();
    else onExit();
  }, [onExit]);

  // Keys work anywhere on the presentation. Escape always leaves.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const cmd = keyCommand(e.key);
      if (!cmd) return;
      if (cmd === 'exit') {
        e.preventDefault();
        exit();
        return;
      }
      if (cmd === 'next') step(1);
      else if (cmd === 'prev') step(-1);
      else if (cmd === 'first') goto('first');
      else if (cmd === 'last') goto('last');
      else if (cmd === 'notes') openNotes();
      else if (cmd === 'fullscreen') {
        if (document.fullscreenElement) void document.exitFullscreen();
        else void document.documentElement.requestFullscreen?.().catch(() => undefined);
      }
      if (cmd === 'next' || cmd === 'prev') e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // Handlers read the current step and exit; they are rebuilt when those change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, exit, mode, boards.length]);

  const onClickSlide = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    step(clickCommand(e.clientX - rect.left, rect.width) === 'next' ? 1 : -1);
  };

  const total = boards.length;
  const position = mode === 'prototype' ? boards.findIndex((b) => b.id === boardId) : index;
  const progress = total > 0 ? ((Math.max(0, position) + 1) / total) * 100 : 0;
  const title = current?.name ?? design.title;

  return (
    <section
      aria-label={`Presenting ${design.title}`}
      onFocus={() => { setFocusWithin(true); wake(); }}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocusWithin(false); }}
      data-present-stage=""
      className="fixed inset-0 z-50 overflow-hidden bg-[#0b0b0d] text-[#eceef2]"
    >
      {/* The board sits between the two bars, with a gap under each bar, so the bars never cover the design or its own tab bar. */}
      <div ref={stage} className={`absolute inset-x-0 flex justify-center overflow-hidden ${mode === 'web' ? 'items-start' : 'items-center'}`} style={{ top: BAR_ZONE, bottom: BAR_ZONE }}>
        {current ? (
          <div
            className={framed ? 'rounded-[44px] border border-[#3a3d46] bg-[#2a2c33] shadow-2xl' : 'shadow-2xl'}
            style={{ boxSizing: 'border-box', width: (shownW + pad) * scale, height: (shownH + pad) * scale, padding: framed ? BEZEL * scale : 0 }}
          >
            {/* The screen box is exactly the scaled size; the board inside is drawn at full size and scaled from its top-left corner. */}
            <div className="relative overflow-hidden" style={{ width: shownW * scale, height: shownH * scale }}>
              <iframe
                ref={frame}
                key={`${current.id}-${widthId}`}
                title={`${current.name}`}
                srcDoc={srcDoc}
                sandbox="allow-scripts"
                className={mode === 'web' ? 'block border-0' : 'block border-0 bg-white'}
                style={{ width: shownW, height: shownH, transform: `scale(${scale})`, transformOrigin: 'top left' }}
              />
              {mode === 'slides' ? (
                <div role="presentation" onClick={onClickSlide} className="absolute inset-0 cursor-pointer" />
              ) : null}
            </div>
          </div>
        ) : (
          <p className="text-[#c9ccd4]">This design has no boards to show.</p>
        )}
      </div>

      <div className={`absolute inset-x-0 top-0 flex items-center justify-between gap-3 bg-gradient-to-b from-black/80 to-transparent px-3 py-2 text-sm transition-opacity duration-300 ${barsShown ? 'opacity-100' : 'pointer-events-none opacity-0'}`}>
        <div className="flex min-w-0 items-center gap-2">
          {mode === 'prototype' && history.length > 0 ? (
            <button type="button" className={BUTTON} onClick={() => { const back = goBack(history); setHistory(back.history); if (back.target) setBoardId(back.target); }}>
              <ChevronLeft size={18} strokeWidth={1.8} aria-hidden />
              Back
            </button>
          ) : null}
          <span className="truncate font-medium">{design.title}</span>
          <span className="truncate text-[#9da2ad]">{title}</span>
        </div>
        <div className="flex items-center gap-1">
          {mode === 'web' ? (
            <div role="radiogroup" aria-label="Width" className="flex items-center gap-1">
              {PRESENT_WIDTHS.map((w) => (
                <label key={w.id} className={`${BUTTON} cursor-pointer ${widthId === w.id ? 'bg-white/15' : ''}`}>
                  <input type="radio" name={`${liveId}-width`} value={w.id} checked={widthId === w.id} onChange={() => setWidthId(w.id)} className="sr-only" />
                  <MonitorSmartphone size={16} strokeWidth={1.8} aria-hidden />
                  {w.label}
                </label>
              ))}
            </div>
          ) : null}
          {mode !== 'prototype' ? <button type="button" className={BUTTON} onClick={openNotes} aria-label="Open speaker notes (N)"><StickyNote size={16} strokeWidth={1.8} aria-hidden />Notes</button> : null}
          <button type="button" className={BUTTON} onClick={() => void document.documentElement.requestFullscreen?.().catch(() => undefined)} aria-label="Full screen (F)"><Maximize2 size={16} strokeWidth={1.8} aria-hidden /></button>
          <button type="button" className={BUTTON} onClick={exit} aria-label="Leave the presentation (Escape)"><X size={18} strokeWidth={1.8} aria-hidden />Leave</button>
        </div>
      </div>

      <div className={`absolute inset-x-0 bottom-0 flex items-center gap-3 bg-gradient-to-t from-black/80 to-transparent px-3 py-2 text-sm transition-opacity duration-300 ${barsShown ? 'opacity-100' : 'pointer-events-none opacity-0'}`}>
        <button type="button" className={BUTTON} onClick={() => (mode === 'prototype' ? setBoardId(boards[Math.max(0, position - 1)]?.id ?? boardId) : step(-1))} disabled={position <= 0} aria-label="Previous board">
          <ChevronLeft size={18} strokeWidth={1.8} aria-hidden />
        </button>
        <div role="progressbar" aria-label="Progress" aria-valuemin={1} aria-valuemax={Math.max(1, total)} aria-valuenow={Math.max(0, position) + 1} aria-valuetext={progressText(Math.max(0, position), total)} className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/15">
          <div className="h-full rounded-full bg-[#7aa2ff] transition-[width]" style={{ width: `${progress}%` }} />
        </div>
        <span id={liveId} aria-live="polite" className="min-w-20 text-right tabular-nums text-[#b9bdc7]">{progressText(Math.max(0, position), total)}</span>
        <button type="button" className={BUTTON} onClick={() => (mode === 'prototype' ? setBoardId(boards[Math.min(boards.length - 1, position + 1)]?.id ?? boardId) : step(1))} disabled={position >= total - 1} aria-label="Next board">
          <ChevronRight size={18} strokeWidth={1.8} aria-hidden />
        </button>
      </div>
    </section>
  );
}
