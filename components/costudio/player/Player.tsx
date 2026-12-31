'use client';

import { Maximize2, Pause, Play, SkipBack, SkipForward } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { FORMAT_SIZE, type Format, type Project } from '@/lib/costudio/types';
import { IconButton } from '@/components/ui/Button';
import { assetUrl } from '../api';
import type { Plan } from '@/lib/costudio/timeline';
import { formatLabel, safeArea } from '../model/format';
import { motionNote } from '../model/motion';
import { shortcutFor } from '../model/shortcuts';
import { cameraTransform } from './cameraTransform';
import { filmSeconds, frameAt, wordIndexAt } from './playback';
import { placeTitle } from './titleBox';

export interface PlayerProps {
  project: Project;
  /** The film's plan (lib/costudio/timeline.ts): where each shot sits, the same as the exported film. */
  plan: Plan;
  format: Format;
  onFormat: (f: Format) => void;
  /** The shot the player is on. The storyboard selects the same shot. */
  selectedIndex: number;
  /** The time in the film, a few times a second, for the timeline's playhead. */
  onTime?: (t: number) => void;
  onSelectIndex: (i: number) => void;
  phone: boolean;
}

function seconds(t: number): string {
  const s = Math.floor(t);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * The draft film, drawn in the browser from the stills, camera moves, titles, captions and sound, so Play works before any file
 * is made. Two picture layers, one clock: the frame is worked out from the time, and a cut or a crossfade switches layers.
 */
export function Player({ project, plan, format, onFormat, selectedIndex, onSelectIndex, onTime, phone }: PlayerProps) {
  const placed = plan.placed;
  const total = filmSeconds(placed);
  const placedRef = useRef(placed);
  const [playing, setPlaying] = useState(false);
  const [shown, setShown] = useState({ index: -1, word: -1, t: 0 });
  const [showSafe, setShowSafe] = useState(false);
  const [reduced, setReduced] = useState(false);
  const clock = useRef(0);
  const layers = useRef<[HTMLDivElement | null, HTMLDivElement | null]>([null, null]);
  const front = useRef(0);
  const shownIndex = useRef(-1);
  const audio = useRef<HTMLAudioElement | null>(null);
  const playingRef = useRef(false);
  const selectedRef = useRef(selectedIndex);
  // The clock reads the latest shots and selection without restarting when they change.
  useEffect(() => {
    placedRef.current = placed;
    selectedRef.current = selectedIndex;
  });

  useEffect(() => {
    setReduced(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false);
  }, []);

  /** Paints the frame at time t without a re-render, except when the shot or the word changes. */
  const paint = (t: number) => {
    const list = placedRef.current;
    const { index, local } = frameAt(list, t);
    const shot = project.shots[index];
    const p = list[index];
    if (!shot || !p) return;
    if (index !== shownIndex.current) {
      shownIndex.current = index;
      const next = 1 - front.current;
      const incoming = layers.current[next];
      const outgoing = layers.current[front.current];
      const url = shot.still ? shot.takes.find((k) => k.id === shot.still)?.asset : undefined;
      if (incoming) {
        incoming.style.backgroundImage = url ? `url("${assetUrl(project.id, url)}")` : 'none';
        incoming.style.opacity = p.overlap > 0 ? '0' : '1';
        incoming.style.zIndex = '2';
      }
      if (outgoing) outgoing.style.zIndex = '1';
      front.current = next;
      if (!p.overlap && outgoing) outgoing.style.opacity = '0';
      if (playingRef.current && project.voice.on && shot.line && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
        window.speechSynthesis.speak(new SpeechSynthesisUtterance(shot.line));
      }
      if (playingRef.current && selectedRef.current !== index) onSelectIndex(index);
    }
    const top = layers.current[front.current];
    if (top) {
      top.style.transform = cameraTransform(shot.move, shot.seconds > 0 ? local / Math.max(p.seconds, 0.01) : 0, reduced);
      top.style.opacity = '1';
      if (p.overlap > 0 && local < p.overlap) {
        const below = layers.current[1 - front.current];
        if (below) below.style.opacity = String(1 - local / p.overlap);
      }
    }
    const word = wordIndexAt(p.words, local);
    setShown((s) => (s.index === index && s.word === word && Math.abs(s.t - t) < 0.25 ? s : { index, word, t }));
  };

  const seek = (t: number) => {
    clock.current = Math.min(Math.max(0, t), total);
    paint(clock.current);
  };

  // One clock: a single frame loop that moves the time forward while the film plays.
  useEffect(() => {
    if (!playing) {
      audio.current?.pause();
      if ('speechSynthesis' in window) window.speechSynthesis.cancel();
      return;
    }
    if (project.music.asset) {
      if (!audio.current) audio.current = new Audio(assetUrl(project.id, project.music.asset!));
      audio.current.src = assetUrl(project.id, project.music.asset!);
      audio.current.volume = Math.min(1, Math.max(0, project.music.level * 0.5));
      void audio.current.play().catch(() => {});
    }
    let last = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      clock.current += (now - last) / 1000;
      last = now;
      if (clock.current >= filmSeconds(placedRef.current)) {
        clock.current = filmSeconds(placedRef.current);
        paint(clock.current);
        setPlaying(false);
        return;
      }
      paint(clock.current);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
    // The clock restarts only when play starts or stops; the layers and the time carry on from where they were.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing]);

  useEffect(() => {
    playingRef.current = playing;
  }, [playing]);

  useEffect(() => onTime?.(shown.t), [shown.t, onTime]);

  // The storyboard selects a shot: the film moves to its start.
  useEffect(() => {
    const p = placedRef.current[selectedIndex];
    if (!p || playing) return;
    if (frameAt(placedRef.current, clock.current).index !== selectedIndex) seek(p.start);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedIndex]);

  // Paint the first frame whenever the film changes shape.
  useEffect(() => {
    shownIndex.current = -1;
    seek(clock.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.shots, project.voice.rate]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const action = shortcutFor({ key: e.key, metaKey: e.metaKey, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, targetTag: (e.target as HTMLElement | null)?.tagName ?? '' });
      if (action === 'play') {
        e.preventDefault();
        setPlaying((p) => !p);
      } else if (action === 'next' || action === 'previous') {
        e.preventDefault();
        const i = frameAt(placedRef.current, clock.current).index;
        const to = Math.min(placedRef.current.length - 1, Math.max(0, i + (action === 'next' ? 1 : -1)));
        if (placedRef.current[to]) {
          seek(placedRef.current[to]!.start);
          onSelectIndex(to);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onSelectIndex, seek]);

  const size = FORMAT_SIZE[format];
  const area = safeArea(format);
  const shot = project.shots[shown.index];
  const place = shot?.title ? placeTitle(shot.title.place, area) : null;
  const note = shot ? motionNote(reduced, shot.move) : null;
  const words = shot && shown.index >= 0 ? placed[shown.index]?.words ?? [] : [];
  const stageHeight = phone ? 'min(34vh, 300px)' : 'min(38vh, 340px)';

  return (
    <section aria-label="Film player" className="grid min-w-0 gap-2">
      <div className="flex min-w-0 flex-col items-center gap-2">
        <div
          role="img"
          aria-label={shot ? `Shot ${shown.index + 1}: ${shot.name}` : 'The film is empty'}
          className="relative overflow-hidden rounded-lg bg-black shadow-lg"
          style={{ height: stageHeight, aspectRatio: `${size.width} / ${size.height}`, maxWidth: '100%' }}
        >
          {[0, 1].map((k) => (
            <div key={k} ref={(el) => { layers.current[k] = el; }} className="absolute inset-0 bg-ink-900 bg-cover bg-center" style={{ opacity: k === 0 ? 1 : 0, zIndex: k === 0 ? 2 : 1, willChange: 'transform, opacity' }} />
          ))}
          {!shot ? <span className="absolute inset-0 grid place-items-center text-sm text-ink-400">Nothing to play yet</span> : null}
          {place && shot?.title ? (
            <div className="absolute z-[3] px-[4%] text-center font-semibold leading-tight text-white drop-shadow" style={{ ...place, fontFamily: project.brand.font, fontSize: 'clamp(12px, 4.5cqw, 36px)', color: project.brand.paper }}>
              {shot.title.text}
            </div>
          ) : null}
          {project.captions.on && words.length > 0 ? (
            <div className="absolute inset-x-[6%] bottom-[9%] z-[3] text-center text-sm leading-snug" style={{ fontFamily: project.brand.font, color: project.brand.paper }}>
              {words.map((w, k) => (
                <span key={k} className={`mx-0.5 rounded px-0.5 ${k === shown.word ? 'bg-black/70' : ''}`}>{w.text}</span>
              ))}
            </div>
          ) : null}
          {showSafe ? <div aria-hidden className="pointer-events-none absolute z-[4] border border-dashed border-accent/80" style={{ inset: `${area.top * 100}% ${area.side * 100}% ${area.bottom * 100}% ${area.side * 100}%` }} /> : null}
        </div>

        <div className="flex w-full min-w-0 flex-wrap items-center gap-2" role="toolbar" aria-label="Playback">
          <IconButton icon={SkipBack} label="Previous shot" tip="Previous shot (←)" size="sm" disabled={shown.index <= 0} onClick={() => { const to = Math.max(0, shown.index - 1); seek(placed[to]?.start ?? 0); onSelectIndex(to); }} />
          <IconButton icon={playing ? Pause : Play} label={playing ? 'Pause' : 'Play'} tip={playing ? 'Pause (Space)' : 'Play (Space)'} tone="go" filled size="md" onClick={() => setPlaying((p) => !p)} disabled={placed.length === 0} />
          <IconButton icon={SkipForward} label="Next shot" tip="Next shot (→)" size="sm" disabled={shown.index >= placed.length - 1} onClick={() => { const to = Math.min(placed.length - 1, shown.index + 1); seek(placed[to]?.start ?? 0); onSelectIndex(to); }} />
          <input
            type="range"
            aria-label="Position in the film"
            min={0}
            max={Math.max(total, 0.1)}
            step={0.1}
            value={Math.min(shown.t, total)}
            onChange={(e) => seek(Number(e.target.value))}
            className="h-11 min-w-0 flex-1 accent-accent"
          />
          <span className="whitespace-nowrap text-xs tabular-nums text-ink-300">{seconds(shown.t)} of {seconds(total)}</span>
        </div>

        <div className="flex w-full flex-wrap items-center gap-2">
          <div role="radiogroup" aria-label="Shape" className="flex gap-1">
            {project.formats.map((f) => (
              <button key={f} type="button" role="radio" aria-checked={f === format} onClick={() => onFormat(f)} className={`inline-flex min-h-9 items-center rounded-md px-2.5 text-xs md:min-h-8 ${f === format ? 'bg-accent/15 text-accent' : 'text-ink-300 hover:bg-ink-800'} focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent`} title={formatLabel(f)}>
                {f}
              </button>
            ))}
          </div>
          <IconButton icon={Maximize2} label="Show safe area" tip="Show the safe area, where titles stay clear" size="sm" pressed={showSafe} onClick={() => setShowSafe((v) => !v)} />
        </div>
        {note ? <p className="text-xs text-ink-400">{note}</p> : null}
      </div>
    </section>
  );
}
