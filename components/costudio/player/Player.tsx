'use client';

import { Maximize2, Pause, Play, SkipBack, SkipForward } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { FORMAT_SIZE, type Format, type Project } from '@/lib/costudio/types';
import { captionBox, captionHighlight, plateCss, safeArea, titleBox } from '@/lib/costudio/overlayRules';
import { IconButton } from '@/components/ui/Button';
import { assetUrl, duckCurve, listenLine } from '../api';
import type { Plan } from '@/lib/costudio/timeline';
import { formatLabel } from '../model/format';
import { motionNote } from '../model/motion';
import { shortcutFor } from '../model/shortcuts';
import { cameraStyleFor } from './cameraTransform';
import { clipCameraOf, filmMoveFor } from '@/lib/costudio/clipCamera';
import { focusOf } from '@/lib/costudio/camera';
import { filmSeconds, frameAt, lineAt, lineRequests } from './playback';
import { voiceGainOf } from '@/lib/costudio/mix';
import { placeTitle } from './titleBox';
import { cueAt } from '@/lib/costudio/overlayRules';
import { overlaysByShot, titleTypeCss, type ShotOverlays } from './overlays';
import { FilmSound } from './sound';
import { gainAudioFactory } from './gainAudio';
import { useBedSource } from './bedSource';
import { VoiceClips, type ClipResult } from './voiceClips';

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
  /** Called when a spoken line's real length is known, so the plan can use it. */
  onVoiceReady?: () => void;
  phone: boolean;
}

/** Shows a clip in one picture layer, or hides it. A clip is muted, and the picture is the clip, not the still. */
function showClip(v: HTMLVideoElement | null, src: string | null): void {
  if (!v) return;
  if (!src) {
    v.pause?.();
    v.style.display = 'none';
    return;
  }
  if (v.getAttribute('data-src') !== src) {
    v.setAttribute('data-src', src);
    v.src = src;
  }
  v.style.display = 'block';
}

/**
 * Keeps a clip at the shot's own time, as the film is exported: from its first frame, and held on its last frame when the shot is
 * longer. It plays only while the film plays, and is not started again once it has ended.
 */
export function syncClip(v: HTMLVideoElement, local: number, playing: boolean, seek: boolean): void {
  // Past the clip's end the time asked for stays at its last frame: asking for a later one would seek again on every frame.
  const last = Number.isFinite(v.duration) ? Math.max(0, v.duration - 0.05) : Infinity;
  const want = Math.min(local, last);
  if (Math.abs(v.currentTime - want) > (seek ? 0.01 : 0.3)) v.currentTime = want;
  if (playing && v.paused && !v.ended && want < last) void v.play?.()?.catch?.(() => undefined);
  if (!playing && !v.paused) v.pause?.();
}

function seconds(t: number): string {
  const s = Math.floor(t);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * The film, drawn in the browser from the stills, camera moves, titles, captions and sound, so Play works before any file is made.
 * Two picture layers, one clock: the frame is worked out from the time, and a cut or a crossfade switches layers. The captions, titles
 * and their boxes follow the exported film's rules (overlayRules.ts). Each spoken line is the film's own voice, made by the server,
 * and the music follows the same clock (player/sound.ts). A line whose voice cannot be made is said with the browser's voice.
 */
export function Player({ project, plan, format, onFormat, selectedIndex, onSelectIndex, onTime, onVoiceReady, phone }: PlayerProps) {
  const placed = plan.placed;
  const total = filmSeconds(placed);
  const placedRef = useRef(placed);
  const projectRef = useRef(project);
  const [playing, setPlaying] = useState(false);
  const [shown, setShown] = useState({ index: -1, cue: -1, t: 0 });
  const [showSafe, setShowSafe] = useState(false);
  // The shots whose line could not be made in the film's voice, so the player says so, quietly.
  const [failedShots, setFailedShots] = useState<string[]>([]);
  const [sound] = useState(() => new FilmSound(gainAudioFactory()));
  const clock = useRef(0);
  const layers = useRef<[HTMLDivElement | null, HTMLDivElement | null]>([null, null]);
  const videos = useRef<[HTMLVideoElement | null, HTMLVideoElement | null]>([null, null]);
  const front = useRef(0);
  const shownIndex = useRef(-1);
  const playingRef = useRef(false);
  const selectedRef = useRef(selectedIndex);
  const onVoiceReadyRef = useRef(onVoiceReady);
  const onSelectRef = useRef(onSelectIndex);
  const paintRef = useRef<(t: number, seek?: boolean) => void>(() => undefined);
  const seekRef = useRef<(t: number) => void>(() => undefined);
  const clips = useRef<VoiceClips | null>(null);
  const overlays = useMemo(() => overlaysByShot(project, placed, format), [project, placed, format]);
  const overlaysRef = useRef(overlays);

  // The clock reads the latest shots and selection without restarting when they change.
  useEffect(() => {
    placedRef.current = placed;
    projectRef.current = project;
    overlaysRef.current = overlays;
    selectedRef.current = selectedIndex;
    onVoiceReadyRef.current = onVoiceReady;
    onSelectRef.current = onSelectIndex;
  });

  const reduced = useSyncExternalStore(subscribeReducedMotion, reducedMotionNow, () => false);

  // The film's music: one element, kept to the film clock. A new file is loaded once; the level is applied as it changes.
  // The same bed the export mixes, at the film's length (bedSource.ts), so the music does not loop a shorter stored bed.
  const musicSrc = useBedSource(project, plan.total, project.music.asset ? assetUrl(project.id, project.music.asset) : null);
  useEffect(() => {
    sound.setMusic(musicSrc, project.music.level, project.music.under ?? 1);
  }, [musicSrc, project.music.level, project.music.under, sound]);

  // The music's duck under the voices: the export's own gains (duck.ts), read again when the plan changes (a line made or moved).
  useEffect(() => {
    let live = true;
    void duckCurve(project.id).then((curve) => {
      // A curve that could not be read is not "no voice": the player then keeps the last curve, or its own fixed duck.
      if (live && curve) sound.setDuckCurve(curve);
    }).catch(() => undefined);
    return () => {
      live = false;
    };
  }, [project.id, plan, sound]);

  // The voice's level, as the export mixes it. It can be above 1 (see gainAudio.ts).
  useEffect(() => {
    sound.setVoiceLevel(voiceGainOf(project.voice.level));
  }, [project.voice.level, sound]);

  // The spoken lines: each is made in the film's voice once its text has been still, and kept on the page for playback.
  useEffect(() => {
    const filmId = project.id;
    const c = new VoiceClips({
      // The tag is the line's voice and speed: the voice is the shot's own, or the film's (lineRequests).
      listen: (text: string, tag?: string): Promise<ClipResult | null> => listenLine(filmId, text, tag ? tag.slice(0, tag.lastIndexOf('|')) : undefined),
      onChange: (shot, status, result) => {
        if (status === 'ready' && result) {
          sound.setLine(shot, assetUrl(filmId, result.asset), result.seconds);
          onVoiceReadyRef.current?.();
          paintRef.current(clock.current, true);
        } else {
          sound.dropLine(shot);
        }
        setFailedShots((prev) => (status === 'failed' ? (prev.includes(shot) ? prev : [...prev, shot]) : prev.filter((x) => x !== shot)));
      },
    });
    clips.current = c;
    return () => {
      c.cancel();
      clips.current = null;
    };
    // The page's sound is kept for the life of the player; a new film gets a new set of clips.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id]);

  useEffect(() => {
    const c = clips.current;
    if (!c) return;
    const ids = new Set(project.shots.map((s) => s.id));
    for (const r of lineRequests(project)) c.request(r.shot, r.text, r.tag);
    c.keep(ids);
    sound.keepLines(ids);
  }, [project, project.shots, project.voice.on, project.voice.name, project.voice.rate, sound]);

  /** Paints the frame at time t without a re-render, except when the shot or the caption changes. */
  const paint = (t: number, seek = false) => {
    const list = placedRef.current;
    const p0 = projectRef.current;
    const { index, local } = frameAt(list, t);
    const shot = p0.shots[index];
    const p = list[index];
    if (!shot || !p) return;
    const clipTake = shot.clip ? shot.takes.find((t) => t.id === shot.clip && t.kind === 'clip') ?? null : null;
    if (index !== shownIndex.current) {
      shownIndex.current = index;
      const next = 1 - front.current;
      const incoming = layers.current[next];
      const outgoing = layers.current[front.current];
      const url = shot.still ? shot.takes.find((k) => k.id === shot.still)?.asset : undefined;
      videos.current[front.current]?.pause?.();
      if (incoming) {
        // The still stays behind a clip, so nothing goes black while the clip loads.
        incoming.style.backgroundImage = url ? `url("${assetUrl(p0.id, url)}")` : 'none';
        showClip(videos.current[next] ?? null, clipTake ? assetUrl(p0.id, clipTake.asset) : null);
        const focus = focusOf(p0, shot);
        incoming.style.backgroundPosition = `${focus.x * 100}% ${focus.y * 100}%`;
        incoming.style.opacity = p.overlap > 0 ? '0' : '1';
        incoming.style.zIndex = '2';
      }
      if (outgoing) outgoing.style.zIndex = '1';
      front.current = next;
      if (!p.overlap && outgoing) outgoing.style.opacity = '0';
      // A line whose voice could not be made is said with the browser's voice, quietly. Any other line is the film's own sound.
      if (playingRef.current && p0.voice.on && shot.line && clips.current?.status(shot.id) === 'failed' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
        window.speechSynthesis.speak(new SpeechSynthesisUtterance(shot.line));
      }
      if (playingRef.current && selectedRef.current !== index) onSelectRef.current(index);
    }
    const topClip = videos.current[front.current];
    if (clipTake && topClip) syncClip(topClip, local, playingRef.current, seek);
    const top = layers.current[front.current];
    if (top) {
      // A clip keeps its own motion and gets the same camera as the export (lib/costudio/clipCamera.ts): the chosen move over the shot,
      // or, for Fixed camera on a shorter clip, a slow push in over the rest.
      // An older clip has its move in its words, so the film gives it none: the preview does the same.
      const clipMove = clipTake ? filmMoveFor(shot.move, { steady: clipTake.camera === 'steady' }) : shot.move;
      const cam = clipTake
        ? clipCameraOf(clipMove, clipTake.seconds ?? p.seconds, p.seconds, local)
        : { move: shot.move, progress: shot.seconds > 0 ? local / Math.max(p.seconds, 0.01) : 0 };
      const camera = cameraStyleFor(cam.move, cam.progress, reduced, focusOf(p0, shot));
      top.style.transform = camera.transform;
      top.style.transformOrigin = camera.origin === 'top left' ? '0 0' : '50% 50%';
      top.style.opacity = '1';
      if (p.overlap > 0 && local < p.overlap) {
        const below = layers.current[1 - front.current];
        if (below) below.style.opacity = String(1 - local / p.overlap);
      }
    }
    // The line heard at this time is the export's line (its start on the film's clock), which may have begun in an earlier shot.
    sound.sync({ t, playing: playingRef.current, line: lineAt(list, (id) => sound.secondsOf(id), t), seek });
    const ov = overlaysRef.current.get(shot.id);
    const cue = ov ? cueAt(ov.cues, local) : -1;
    // A seek (the slider, a keyboard step) always shows its place: a small step under a quarter second must not snap the slider back.
    setShown((s) => (!seek && s.index === index && s.cue === cue && Math.abs(s.t - t) < 0.25 ? s : { index, cue, t }));
  };

  const seek = (t: number) => {
    clock.current = Math.min(Math.max(0, t), filmSeconds(placedRef.current));
    paint(clock.current, true);
  };
  // The latest paint and seek, for the frame loop, the sound and the keyboard, which are set up once.
  useEffect(() => {
    paintRef.current = paint;
    seekRef.current = seek;
  });

  // One clock: a single frame loop that moves the time forward while the film plays.
  useEffect(() => {
    playingRef.current = playing;
    if (!playing) {
      sound.stop();
      for (const v of videos.current) v?.pause?.();
      if ('speechSynthesis' in window) window.speechSynthesis.cancel();
      return;
    }
    // A play starts the shot afresh, so its line is started (or spoken, when its sound cannot be made) even on the first shot.
    shownIndex.current = -1;
    paint(clock.current, true);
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
  }, [project.shots, project.voice.rate, overlays]);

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
          seekRef.current(placedRef.current[to]!.start);
          onSelectRef.current(to);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Clean up the sound when the player goes away.
  useEffect(() => () => sound.dispose(), [sound]);

  const size = FORMAT_SIZE[format];
  const area = safeArea(format);
  const shot = project.shots[shown.index];
  const ov: ShotOverlays | undefined = shot ? overlays.get(shot.id) : undefined;
  const titleText = ov?.title ?? null;
  const cue = ov && shown.cue >= 0 ? ov.cues[shown.cue] ?? null : null;
  const note = shot ? motionNote(reduced, shot.move) : null;
  // On a short window the player gives room to the storyboard: at least one whole row of cards stays in view at 1024 x 768.
  const stageMax = phone ? 'min(34vh, 300px)' : 'clamp(150px, calc(100vh - 560px), 260px)';
  // The frame keeps the shape's proportions: its width follows from the height it may take, so a phone never stretches a picture.
  const stageWidth = `min(100%, calc(${stageMax} * ${size.width} / ${size.height}))`;
  const plate = plateCss(project.brand);
  const tb = titleBox();
  const cb = captionBox(format, project.captions.style);
  const highlight = captionHighlight(project.brand);
  const browserVoiceShots = project.voice.on ? project.shots.filter((s) => s.line.trim() && failedShots.includes(s.id)).length : 0;
  const wordIndex: number[][] = [];
  let wordCount = 0;
  for (const line of cue?.lines ?? []) wordIndex.push(line.map(() => wordCount++));

  return (
    <section aria-label="Film player" className="grid min-w-0 gap-2">
      <div className="flex min-w-0 flex-col items-center gap-2">
        <div
          role="img"
          aria-label={shot ? `Shot ${shown.index + 1}: ${shot.name}` : 'The film is empty'}
          className="relative overflow-hidden rounded-lg bg-black shadow-lg"
          style={{ width: stageWidth, aspectRatio: `${size.width} / ${size.height}`, maxWidth: '100%', containerType: 'size' }}
        >
          {[0, 1].map((k) => (
            <div key={k} ref={(el) => { layers.current[k] = el; }} className="absolute inset-0 bg-ink-900 bg-cover bg-center" style={{ opacity: k === 0 ? 1 : 0, zIndex: k === 0 ? 2 : 1, willChange: 'transform, opacity' }}>
              <video ref={(el) => { videos.current[k] = el; if (el) el.muted = true; }} playsInline preload="auto" aria-hidden tabIndex={-1} className="absolute inset-0 h-full w-full object-cover" style={{ display: 'none' }} />
            </div>
          ))}
          {!shot ? <span className="absolute inset-0 grid place-items-center text-sm text-ink-400">Nothing to play yet</span> : null}
          {titleText && shot?.title ? (
            <div className="absolute z-[3] flex justify-center" style={placeTitle(shot.title.place, format)}>
              <span
                className="text-center"
                style={{
                  background: plate,
                  color: project.brand.paper,
                  fontFamily: project.brand.font,
                  fontWeight: 800,
                  lineHeight: tb.lineHeight,
                  letterSpacing: '-0.01em',
                  borderRadius: `${(tb.radiusShare * 100).toFixed(2)}cqw`,
                  padding: `${(tb.padYShare * 100).toFixed(2)}cqw ${(tb.padXShare * 100).toFixed(2)}cqw`,
                  fontSize: titleTypeCss(titleText),
                }}
              >
                {titleText.map((l, i) => <span key={i} className="block">{l}</span>)}
              </span>
            </div>
          ) : null}
          {project.captions.on && cue ? (
            <div className="absolute z-[3] flex justify-center" style={{ left: `${area.left * 100}%`, right: `${area.right * 100}%`, bottom: `${(cb.bottomShare * 100).toFixed(2)}%` }}>
              <span
                className="text-center"
                style={{
                  background: plate,
                  color: project.brand.paper,
                  fontFamily: project.brand.font,
                  fontWeight: cb.weight,
                  lineHeight: cb.lineHeight,
                  borderRadius: `${(cb.radiusShare * 100).toFixed(2)}cqw`,
                  padding: `${cb.padY}em ${cb.padX}em`,
                  fontSize: `calc(min(100cqw, 100cqh) * ${cb.typeShare})`,
                }}
              >
                {cue.lines.map((line, li) => (
                  <div key={li}>
                    {line.map((w, k) => {
                      const on = project.captions.style === 'karaoke' && cue.hi === wordIndex[li]![k];
                      return (
                        <span key={k}>
                          {k > 0 ? ' ' : ''}
                          <span style={on ? { color: highlight } : undefined}>{w}</span>
                        </span>
                      );
                    })}
                  </div>
                ))}
              </span>
            </div>
          ) : null}
          {showSafe ? <div aria-hidden className="pointer-events-none absolute z-[4] border border-dashed border-accent/80" style={{ inset: `${area.top * 100}% ${area.right * 100}% ${(1 - area.bottom) * 100}% ${area.left * 100}%` }} /> : null}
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
        {browserVoiceShots > 0 ? (
          <p className="text-xs text-ink-500" title="The film's voice could not be made for these lines, so this Mac's voice says them.">
            {browserVoiceShots === 1 ? 'One line uses this Mac’s voice.' : `${browserVoiceShots} lines use this Mac’s voice.`}
          </p>
        ) : null}
      </div>
    </section>
  );
}

/** Whether the person asks for less motion, read live so a change in the system setting is seen at once. */
function subscribeReducedMotion(onChange: () => void): () => void {
  const query = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  query?.addEventListener?.('change', onChange);
  return () => query?.removeEventListener?.('change', onChange);
}
function reducedMotionNow(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}
