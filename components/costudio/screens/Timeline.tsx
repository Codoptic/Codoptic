'use client';

import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import type { Shot } from '@/lib/costudio/types';
import { blockShares } from '../model/timelineShares';
import { firstWords } from '../model/shotState';
import { TRIM_STEP, trimChange, type LineNeed } from '../model/trim';

export interface TimelineProps {
  shots: Shot[];
  selectedId: string | null;
  music: string | null;
  voiceOn: boolean;
  playhead: number;
  onSelect: (id: string) => void;
  /** A trim of a shot's start or end: the clip's in-point (`from`) and the shot's length (`seconds`). The engine checks it. */
  onTrim: (shotId: string, change: { from: number; seconds: number }) => void;
  /** The length a shot's line needs, and whether the voice has made it. The ends stop there. Null when the shot has no line. */
  needFor?: (shot: Shot) => LineNeed | null;
}

const MIN = 1;
const MAX = 20;
/** The edge of a shot can be pulled in steps of half a second. */
const STEP = 0.5;

type Drag = { id: string; edge: 'start' | 'end'; startX: number; pxPerSecond: number; delta: number };

/** The film in a slim bar: a block per shot in proportion to its length, a voice row and a music row. Each edge trims the shot. */
export function Timeline({ shots, selectedId, music, voiceOn, playhead, onSelect, onTrim, needFor }: TimelineProps) {
  const [edgeNote, setEdgeNote] = useState<{ id: string; text: string } | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const total = shots.reduce((a, s) => a + s.seconds, 0);
  const shares = blockShares(shots.map((s) => s.seconds));

  /** One step of a trim, from the keys or a drag: the engine gets the change, and the bar says why a line stopped it. */
  const trimBy = (shot: Shot, edge: 'start' | 'end', delta: number) => {
    const { change, note } = trimChange(shot, edge, delta, needFor?.(shot) ?? null);
    setEdgeNote(note ? { id: shot.id, text: note } : null);
    if (change) onTrim(shot.id, change);
  };

  const onDown = (e: PointerEvent<HTMLSpanElement>, shot: Shot, edge: 'start' | 'end') => {
    e.stopPropagation();
    const width = bar.current?.getBoundingClientRect().width ?? 0;
    if (width <= 0 || total <= 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDrag({ id: shot.id, edge, startX: e.clientX, pxPerSecond: width / total, delta: 0 });
  };
  const onMove = (e: PointerEvent<HTMLSpanElement>) => {
    if (!drag) return;
    const raw = (e.clientX - drag.startX) / drag.pxPerSecond;
    setDrag({ ...drag, delta: Math.round(raw / STEP) * STEP });
  };
  const onUp = () => {
    if (drag && drag.delta !== 0) {
      const shot = shots.find((x) => x.id === drag.id);
      if (shot) trimBy(shot, drag.edge, drag.delta);
    }
    setDrag(null);
  };
  const onEdgeKey = (e: KeyboardEvent<HTMLSpanElement>, shot: Shot, edge: 'start' | 'end') => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    e.stopPropagation();
    // Each arrow moves the edge by a tenth of a second, in the way the edge moves: right is later for both edges.
    trimBy(shot, edge, e.key === 'ArrowRight' ? TRIM_STEP : -TRIM_STEP);
  };

  const pct = total > 0 ? Math.min(100, (playhead / total) * 100) : 0;

  return (
    <section aria-label="Timeline" className="grid gap-1 rounded-lg border border-ink-800 bg-ink-950 p-2">
      <div className="flex items-center justify-between text-[11px] text-ink-400">
        <span>Timeline</span>
        <span className="tabular-nums">{total.toFixed(total % 1 ? 1 : 0)} s</span>
      </div>
      {edgeNote ? <p role="status" className="text-[11px] text-accent-warm">{shots.find((x) => x.id === edgeNote.id)?.name ?? 'Shot'}: {edgeNote.text}</p> : null}
      <div ref={bar} className="relative flex h-9 gap-px overflow-hidden rounded-md bg-ink-900" role="list" aria-label="Shots on the timeline">
        {shots.map((shot, i) => {
          const dragging = drag?.id === shot.id ? drag : null;
          const shown = dragging ? (dragging.edge === 'end' ? Math.max(MIN, shot.seconds + dragging.delta) : Math.max(MIN, shot.seconds - dragging.delta)) : shot.seconds;
          return (
            <div key={shot.id} data-block={shot.id} role="listitem" className="relative min-w-[10px]" style={{ flexBasis: 0, flexGrow: shown, flexShrink: 1 }}>
              <button
                type="button"
                aria-label={`Shot ${i + 1}, ${shown} seconds: ${shot.name}`}
                aria-current={shot.id === selectedId ? 'true' : undefined}
                onClick={() => onSelect(shot.id)}
                className={`h-full w-full truncate rounded-sm px-4 text-left md:px-3 text-[11px] text-ink-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent ${shot.id === selectedId ? 'bg-accent/30' : 'bg-ink-700 hover:bg-ink-600'}`}
                title={`${shot.name} · ${shown} s`}
              >
                {shares[i] !== undefined && shares[i]! > 6 ? firstWords(shot.name, 3) : ''}
              </button>
              <span
                role="slider"
                tabIndex={0}
                aria-label={`Start of shot ${i + 1}`}
                aria-valuemin={0}
                aria-valuemax={MAX}
                aria-valuenow={0}
                aria-valuetext="Start of the shot"
                onPointerDown={(e) => onDown(e, shot, 'start')}
                onPointerMove={onMove}
                onPointerUp={onUp}
                onKeyDown={(e) => onEdgeKey(e, shot, 'start')}
                className="absolute left-0 top-0 h-full w-3 cursor-ew-resize touch-none after:absolute after:inset-y-1 after:left-1 after:w-0.5 after:rounded after:bg-ink-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent md:w-2"
                style={{ touchAction: 'none' }}
              />
              <span
                role="slider"
                tabIndex={0}
                aria-label={`Length of shot ${i + 1}`}
                aria-valuemin={MIN}
                aria-valuemax={MAX}
                aria-valuenow={shown}
                aria-valuetext={`${shown} seconds`}
                onPointerDown={(e) => onDown(e, shot, 'end')}
                onPointerMove={onMove}
                onPointerUp={onUp}
                onKeyDown={(e) => onEdgeKey(e, shot, 'end')}
                className="absolute right-0 top-0 h-full w-3 cursor-ew-resize touch-none after:absolute after:inset-y-1 after:right-1 after:w-0.5 after:rounded after:bg-ink-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent md:w-2"
                style={{ touchAction: 'none' }}
              />
            </div>
          );
        })}
        <span aria-hidden className="pointer-events-none absolute inset-y-0 w-px bg-accent" style={{ left: `${pct}%` }} />
      </div>
      <div role="group" aria-label="Voice" className="flex h-5 items-center gap-1 text-[11px] text-ink-400">
        <span className="w-12 shrink-0">Voice</span>
        {voiceOn ? (
          <div className="flex min-w-0 flex-1 gap-px">
            {shots.map((s) => (
              <span key={s.id} className={`h-3 rounded-sm ${s.line ? 'bg-accent-cool/60' : 'bg-transparent'}`} style={{ flexBasis: 0, flexGrow: s.seconds }} title={s.line || 'No words'} />
            ))}
          </div>
        ) : <span>Off</span>}
      </div>
      <div role="group" aria-label="Music" className="flex h-5 items-center gap-1 text-[11px] text-ink-400">
        <span className="w-12 shrink-0">Music</span>
        <span className="min-w-0 flex-1 truncate">{music ?? 'No music'}</span>
      </div>
    </section>
  );
}
