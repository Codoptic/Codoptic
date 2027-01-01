'use client';

import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import type { Shot } from '@/lib/costudio/types';
import { blockShares } from '../model/timelineShares';
import { firstWords } from '../model/shotState';
import { TRIM_STEP, stepTrim, trimFloor } from '../model/trim';

export interface TimelineProps {
  shots: Shot[];
  selectedId: string | null;
  music: string | null;
  voiceOn: boolean;
  playhead: number;
  onSelect: (id: string) => void;
  onSeconds: (id: string, seconds: number) => void;
  /** The length a shot's line needs (its spoken length and a breath), or null when it has none. The end stops there. */
  needFor?: (shot: Shot) => number | null;
}

const MIN = 1;
const MAX = 20;
/** The edge of a shot can be pulled in steps of half a second. */
const STEP = 0.5;

/** The film in a slim bar: a block per shot in proportion to its length, a voice row and a music row. An edge changes the length. */
export function Timeline({ shots, selectedId, music, voiceOn, playhead, onSelect, onSeconds, needFor }: TimelineProps) {
  const [edgeNote, setEdgeNote] = useState<{ id: string; text: string } | null>(null);
  const floorOf = (shot: Shot) => trimFloor(shot, needFor?.(shot) ?? null);
  const bar = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ id: string; seconds: number; startX: number; startSeconds: number; pxPerSecond: number } | null>(null);
  const total = shots.reduce((a, s) => a + s.seconds, 0);
  const shares = blockShares(shots.map((s) => s.seconds));

  const onDown = (e: PointerEvent<HTMLSpanElement>, shot: Shot) => {
    e.stopPropagation();
    const width = bar.current?.getBoundingClientRect().width ?? 0;
    if (width <= 0 || total <= 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDrag({ id: shot.id, seconds: shot.seconds, startX: e.clientX, startSeconds: shot.seconds, pxPerSecond: width / total });
  };
  const onMove = (e: PointerEvent<HTMLSpanElement>) => {
    if (!drag) return;
    const next = clamp(drag.startSeconds + (e.clientX - drag.startX) / drag.pxPerSecond);
    setDrag({ ...drag, seconds: next });
  };
  const onUp = () => {
    if (drag) {
      const target = drag.seconds;
      const shot = shots.find((x) => x.id === drag.id);
      const floor = shot ? floorOf(shot) : MIN;
      onSeconds(drag.id, Math.max(floor, Math.round(target / STEP) * STEP));
    }
    setDrag(null);
  };
  const onEdgeKey = (e: KeyboardEvent<HTMLSpanElement>, shot: Shot) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    e.stopPropagation();
    // Each arrow moves the end by a tenth of a second, and stops where the shot's line needs the time.
    const step = stepTrim(shot.seconds, e.key === 'ArrowRight' ? TRIM_STEP : -TRIM_STEP, floorOf(shot));
    setEdgeNote(step.note ? { id: shot.id, text: step.note } : null);
    onSeconds(shot.id, step.seconds);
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
          const seconds = drag?.id === shot.id ? drag.seconds : shot.seconds;
          return (
            <div key={shot.id} data-block={shot.id} role="listitem" className="relative min-w-[10px]" style={{ flexBasis: 0, flexGrow: seconds, flexShrink: 1 }}>
              <button
                type="button"
                aria-label={`Shot ${i + 1}, ${seconds} seconds: ${shot.name}`}
                aria-current={shot.id === selectedId ? 'true' : undefined}
                onClick={() => onSelect(shot.id)}
                className={`h-full w-full truncate rounded-sm px-1 text-left text-[11px] text-ink-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent ${shot.id === selectedId ? 'bg-accent/30' : 'bg-ink-700 hover:bg-ink-600'}`}
                title={`${shot.name} · ${seconds} s`}
              >
                {shares[i] !== undefined && shares[i]! > 6 ? firstWords(shot.name, 3) : ''}
              </button>
              <span
                role="slider"
                tabIndex={0}
                aria-label={`Length of shot ${i + 1}`}
                aria-valuemin={MIN}
                aria-valuemax={MAX}
                aria-valuenow={seconds}
                aria-valuetext={`${seconds} seconds`}
                onPointerDown={(e) => onDown(e, shot)}
                onPointerMove={onMove}
                onPointerUp={onUp}
                onKeyDown={(e) => onEdgeKey(e, shot)}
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

function clamp(n: number): number {
  return Math.min(MAX, Math.max(MIN, Math.round(n / STEP) * STEP));
}
