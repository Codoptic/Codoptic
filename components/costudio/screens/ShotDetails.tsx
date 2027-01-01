'use client';

import { takeLabel } from '../model/takeLabel';
import { Film, ImagePlus, RefreshCw, Volume2 } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { CUTS, MOVES, TITLE_PLACES, type Cut, type Job, type Move, type Reference, type Shot, type ShotFields, type Take } from '@/lib/costudio/types';
import { followsNext, referenceFromLibrary } from '@/lib/costudio/references';
import { assetUrl } from '../api';
import { VOICES } from '../model/voices';
import type { Plan } from '@/lib/costudio/timeline';
import { chosenStill, pictureState } from '../model/shotState';
import { clipIsOlder } from '../model/clipState';
import { clipSeconds } from '../model/format';
import { filmMoveFor, tailWordsOf } from '@/lib/costudio/clipCamera';
import { CommitText } from './Commit';
import { ClipMaker } from './ClipMaker';
import type { ClipControl } from '../client/useClipSetup';
import { TRIM_BUTTON_STEP, needWords, trimChange, type LineNeed } from '../model/trim';
import { hearLine, stopHearing } from '../client/hear';
import type { LibraryItem } from '../api';
import type { LibraryView } from '../client/useLibrary';
import { LibraryPicker, SaveToLibrary } from './Library';
import { kindLabel } from '../model/referenceKind';

export interface ShotDetailsProps {
  filmId: string;
  shot: Shot;
  number: number;
  /** The film's plan: the real or estimated length of this shot's line. */
  plan: Plan;
  jobs: Job[];
  onSet: (fields: ShotFields) => void;
  onMakePicture: () => void;
  onUseTake: (take: string, kind: 'still' | 'clip') => void;
  /** Uses a still and puts the clip back: one step. Without it a still is used with onUseTake. */
  onUseStill?: (stillId: string) => void;
  onUpload: (file: File) => void;
  /** The clip maker of this film. Without it the shot shows no clip button. */
  clip?: ClipControl;
  /** Stops one clip job of the film. */
  onStopJob?: (jobId: string) => void;
  /** Trims the shot's start or end: the engine gets the change (the clip's in-point and the length). */
  onTrim?: (change: { from: number; seconds: number }) => void;
  /** The length this shot's line needs, and whether the voice made it. The trim buttons stop there. */
  trimNeed?: LineNeed | null;
  /** The shot was just added: its spoken-line box takes the keyboard at once. */
  focusLine?: boolean;
  /** Called once the spoken-line box has taken the keyboard, so the request is used up. */
  onFocusedLine?: () => void;
  /** The library: save this shot's person, place or look to it, or use an entry in this shot. Without it the shot shows neither. */
  library?: LibraryView;
  /** Uses a library entry in this shot: one change in the film. */
  onUseLibrary?: (item: LibraryItem) => void;
  /** True while the film is saving: a library entry waits until the film is saved. */
  saving?: boolean;
  /** The film's people, places and looks: the shot names them, and the picture follows them. */
  references?: Reference[];
}

const MOVE_NAMES: Record<Move, string> = { hold: 'Still', push_in: 'Move in', pull_out: 'Move out', pan_left: 'Pan left', pan_right: 'Pan right', tilt_up: 'Tilt up', tilt_down: 'Tilt down' };
const CUT_NAMES: Record<Cut, string> = { cut: 'Cut', crossfade: 'Crossfade', fade_black: 'Fade from black' };
const PLACE_NAMES: Record<(typeof TITLE_PLACES)[number], string> = { centre: 'Middle', lower: 'Lower third', upper: 'Top' };

/** Small moving examples of each camera move, so the person sees what the words mean. No motion when the system asks for less. */
const SAMPLE_CSS = `
@keyframes costudio-move-in { from { transform: scale(1) } to { transform: scale(1.25) } }
@keyframes costudio-move-out { from { transform: scale(1.25) } to { transform: scale(1) } }
@keyframes costudio-pan-left { from { transform: translateX(6%) } to { transform: translateX(-6%) } }
@keyframes costudio-pan-right { from { transform: translateX(-6%) } to { transform: translateX(6%) } }
@keyframes costudio-tilt-up { from { transform: translateY(6%) } to { transform: translateY(-6%) } }
@keyframes costudio-tilt-down { from { transform: translateY(-6%) } to { transform: translateY(6%) } }
.costudio-sample { animation: 2.4s ease-in-out infinite alternate both; }
@media (prefers-reduced-motion: reduce) { .costudio-sample { animation: none; } }`;
const SAMPLE_ANIMATION: Record<Move, string> = { hold: 'none', push_in: 'costudio-move-in', pull_out: 'costudio-move-out', pan_left: 'costudio-pan-left', pan_right: 'costudio-pan-right', tilt_up: 'costudio-tilt-up', tilt_down: 'costudio-tilt-down' };

const SECTION = 'grid gap-2';
const LABEL = 'text-xs font-medium uppercase tracking-wide text-ink-400';

/** One shot's details: its picture and its words, the spoken line against its length, the title, the camera, the cut, and its takes. */
export function ShotDetails(props: ShotDetailsProps) {
  const { shot, number, plan, jobs, onSet } = props;
  const picture = pictureState(shot, jobs);
  const note = lengthNote(shot, plan);
  const chosen = chosenStill(shot);
  const picker = useRef<HTMLInputElement>(null);
  const lineBox = useRef<HTMLDivElement>(null);
  const { onFocusedLine } = props;
  // A shot that was just added takes the keyboard in its spoken-line box, so its words can be written at once.
  // The focus waits a turn: a dialog that holds this panel (a phone's sheet) moves the keyboard to its own button when it opens.
  useEffect(() => {
    if (!props.focusLine) return;
    const timer = setTimeout(() => {
      // The flag is used up even when no words box is there: otherwise it stays set, and choosing this shot later takes the keyboard.
      lineBox.current?.querySelector<HTMLTextAreaElement>('textarea')?.focus();
      onFocusedLine?.();
    }, 0);
    return () => clearTimeout(timer);
  }, [props.focusLine, shot.id, onFocusedLine]);
  const moveName = useId();
  const cutName = useId();
  const titleLabel = useId();
  const [previewId, setPreviewId] = useState<string | null>(null);
  // A preview plays when it is clicked; it starts by itself only when the system allows motion.
  const [reduced] = useState(() => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const videoRef = useRef<HTMLVideoElement>(null);
  const previewTake = shot.takes.find((t) => t.id === previewId && t.kind === 'clip') ?? null;
  const [trimNote, setTrimNote] = useState<string | null>(null);
  const [libMode, setLibMode] = useState<'save' | 'use' | null>(null);
  const [hearing, setHearing] = useState(false);
  const [hearNote, setHearNote] = useState<string | null>(null);
  /** The last library entry picked, with whether the next picture will follow it. Kept for the shot it was picked into. */
  const [picked, setPicked] = useState<{ shot: string; name: string; follows: boolean } | null>(null);
  const references = props.references ?? [];
  const inShot = shot.references.map((id) => references.find((r) => r.id === id)).filter((r): r is Reference => Boolean(r));
  /** Says this shot's line in its own voice and plays it, at most ten seconds, one line at a time. */
  const hear = async () => {
    setHearing(true);
    setHearNote(null);
    const r = await hearLine(props.filmId, shot.line, shot.voice ?? null, () => setHearing(false));
    if (!r.ok && !('stale' in r)) {
      setHearing(false);
      setHearNote(r.detail);
    }
  };
  // Leaving this shot (or its screen) ends a line that is playing.
  useEffect(() => () => stopHearing(), []);
  /** One trim button step on the start or end: a change goes to the engine, a line that stops it is said in words. */
  const trimStep = (edge: 'start' | 'end', delta: number) => {
    const { change, note } = trimChange(shot, edge, delta, props.trimNeed ?? null);
    setTrimNote(note);
    if (change) props.onTrim?.(change);
  };

  return (
    <div className="grid gap-5">
      <style>{SAMPLE_CSS}</style>
      <header className="grid gap-1">
        <p className={LABEL}>Shot {number}</p>
        <CommitText label="Shot name" value={shot.name} onCommit={(name) => onSet({ name })} />
      </header>

      <section className={SECTION} aria-label="Picture">
        <p className={LABEL}>Picture words</p>
        <CommitText multiline label="What the picture shows" value={shot.picture} onCommit={(picture) => onSet({ picture })} placeholder="Subject, place, light, framing. No words to be drawn." />
        <p className={`text-xs ${picture.state === 'failed' ? 'text-red-300' : picture.state === 'older' ? 'text-accent-warm' : 'text-ink-400'}`}>{picture.says}</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={props.onMakePicture} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-ink-600 px-3 text-sm text-ink-100 hover:border-ink-400 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent md:min-h-9">
            <RefreshCw size={16} strokeWidth={1.8} aria-hidden />New picture
          </button>
          {picked && picked.shot === shot.id ? (
            <p role="status" className="inline-flex min-h-11 items-center text-xs text-ink-300 md:min-h-9">
              {picked.follows ? `The next picture will follow ${picked.name}` : `Say ${picked.name} in the picture words so the next picture follows them`}
            </p>
          ) : null}
          <button type="button" onClick={() => picker.current?.click()} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-ink-600 px-3 text-sm text-ink-100 hover:border-ink-400 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent md:min-h-9">
            <ImagePlus size={16} strokeWidth={1.8} aria-hidden />Upload a picture
          </button>
          <input ref={picker} type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" tabIndex={-1} aria-hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) props.onUpload(f); e.target.value = ''; }} />
        </div>
        {inShot.length > 0 ? (
          <div className="grid gap-1" aria-label="In this shot">
            <p className={LABEL}>In this shot</p>
            <ul className="grid gap-1">
              {inShot.map((r) => (
                <li key={r.id} className="flex min-w-0 items-center gap-2 text-sm text-ink-100">
                  <span className="min-w-0 flex-1 truncate">{r.name} <span className="text-xs text-ink-400">({kindLabel(r.kind)})</span></span>
                  <button type="button" aria-label={`Remove ${r.name} from this shot`} title="Remove from this shot" onClick={() => onSet({ references: shot.references.filter((x) => x !== r.id) })} className="inline-flex min-h-11 shrink-0 items-center rounded-lg px-2 text-xs text-ink-300 hover:text-ink-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent md:min-h-8">Remove</button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {props.library ? (
          <div className="grid gap-2" aria-label="Library for this shot">
            <div className="flex flex-wrap gap-2">
              <button type="button" aria-pressed={libMode === 'save'} onClick={() => setLibMode(libMode === 'save' ? null : 'save')} className={`inline-flex min-h-11 items-center rounded-lg border px-3 text-sm md:min-h-9 ${libMode === 'save' ? 'border-accent text-accent' : 'border-ink-600 text-ink-100 hover:border-ink-400'} focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent`}>Save to library</button>
              <button type="button" aria-pressed={libMode === 'use'} onClick={() => setLibMode(libMode === 'use' ? null : 'use')} className={`inline-flex min-h-11 items-center rounded-lg border px-3 text-sm md:min-h-9 ${libMode === 'use' ? 'border-accent text-accent' : 'border-ink-600 text-ink-100 hover:border-ink-400'} focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent`}>From the library</button>
            </div>
            {libMode === 'save' ? <SaveToLibrary shotName={shot.name} disabled={!!props.saving} onSave={(kind, name) => props.library!.save(props.filmId, shot.id, kind, name)} /> : null}
            {libMode === 'use' ? <LibraryPicker library={props.library} disabled={!!props.saving} onPick={(item) => {
              props.onUseLibrary?.(item);
              const ref = referenceFromLibrary(item);
              setPicked({ shot: shot.id, name: item.name, follows: followsNext({ references }, shot, ref) });
            }} /> : null}
            {props.library.notice && libMode ? <p role="status" className="text-xs text-accent-warm">{props.library.notice}</p> : null}
          </div>
        ) : null}
        <p className={`${LABEL} mt-2`}>What moves in a clip</p>
        <CommitText multiline label="What moves" value={shot.action} onCommit={(action) => onSet({ action })} placeholder="The cat turns its head" />
        {props.clip ? <ClipMaker shot={shot} number={number} jobs={jobs} clip={props.clip} onStopJob={props.onStopJob ?? (() => undefined)} /> : null}
      </section>

      <section className={SECTION} aria-label="Takes">
        <p className={LABEL}>Takes ({shot.takes.length})</p>
        {shot.takes.length === 0 ? <p className="text-sm text-ink-400">No takes yet. A new picture adds one here.</p> : null}
        <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1 md:flex-wrap">
          {shot.takes.map((t: Take) => {
            if (t.kind === 'clip') {
              const inFilm = shot.clip === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  data-take={t.id}
                  aria-pressed={previewId === t.id}
                  aria-label={takeLabel(t)} title="Clip. Click to see it, with no sound."
                  onClick={() => { setPreviewId(t.id); void videoRef.current?.play?.()?.catch?.(() => undefined); }}
                  className={`relative grid h-16 w-28 shrink-0 content-end overflow-hidden rounded-md border bg-ink-900 p-1 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent ${previewId === t.id ? 'border-accent ring-2 ring-accent/40' : 'border-ink-700 hover:border-ink-500'}`}
                >
                  <video src={assetUrl(props.filmId, t.asset)} muted playsInline preload="metadata" aria-hidden tabIndex={-1} className="pointer-events-none absolute inset-0 h-full w-full object-cover" />
                  <span data-film-mark className="absolute left-1 top-1 inline-flex items-center gap-1 rounded bg-ink-950/80 px-1 text-[10px] text-ink-100"><Film size={10} strokeWidth={2} aria-hidden />Clip</span>
                  <span className="relative justify-self-start rounded bg-ink-950/80 px-1 text-[10px] tabular-nums text-ink-100">{clipSeconds(t.seconds ?? shot.seconds)}</span>
                  {inFilm ? <span className="absolute bottom-0.5 right-0.5 rounded bg-accent px-1 text-[10px] font-semibold text-ink-950">In film</span> : null}
                </button>
              );
            }
            const on = !shot.clip && chosen?.id === t.id;
            return (
              <button
                key={t.id}
                type="button"
                data-take={t.id}
                aria-pressed={on}
                aria-label={takeLabel(t)} title={t.by}
                onClick={() => (props.onUseStill ? props.onUseStill(t.id) : props.onUseTake(t.id, 'still'))}
                className={`relative h-16 w-28 shrink-0 overflow-hidden rounded-md border bg-ink-900 bg-cover bg-center focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent ${on ? 'border-accent ring-2 ring-accent/40' : 'border-ink-700 hover:border-ink-500'}`}
                style={{ backgroundImage: `url("${assetUrl(props.filmId, t.asset)}")` }}
              >
                {on ? <span className="absolute bottom-0.5 right-0.5 rounded bg-accent px-1 text-[10px] font-semibold text-ink-950">In film</span> : null}
              </button>
            );
          })}
        </div>
        {previewTake ? (
          <div className="grid gap-2 rounded-lg border border-ink-700 p-2" aria-label="Clip preview">
            <video
              ref={videoRef}
              key={previewTake.id}
              src={assetUrl(props.filmId, previewTake.asset)}
              muted
              autoPlay={!reduced}
              loop
              playsInline
              preload="auto"
              aria-label="Clip, no sound"
              className="aspect-video w-full rounded bg-ink-900 object-contain"
            />
            <p className="text-xs text-ink-400">{shot.clip === previewTake.id ? 'The film uses this clip. It has no sound.' : 'A clip with no sound. It is not in the film yet.'}</p>
            {previewTake.seconds !== undefined && tailWordsOf(filmMoveFor(shot.move, { steady: previewTake.camera === 'steady' }), previewTake.seconds, shot.seconds) ? <p className="text-xs text-ink-300">{tailWordsOf(filmMoveFor(shot.move, { steady: previewTake.camera === 'steady' }), previewTake.seconds, shot.seconds)}</p> : null}
            {clipIsOlder(previewTake, shot) ? <p role="status" className="text-xs text-accent-warm">Older than its picture</p> : null}
            <div className="flex flex-wrap gap-2">
              {shot.clip === previewTake.id ? (
                shot.still && props.onUseStill ? (
                  <button type="button" onClick={() => props.onUseStill?.(shot.still!)} className="inline-flex min-h-11 items-center rounded-lg border border-ink-600 px-3 text-sm text-ink-100 hover:border-ink-400 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent md:min-h-9">Use the still</button>
                ) : null
              ) : (
                <button type="button" onClick={() => props.onUseTake(previewTake.id, 'clip')} className="inline-flex min-h-11 items-center rounded-lg bg-accent px-3 text-sm font-medium text-ink-950 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent md:min-h-9">Use this clip</button>
              )}
            </div>
          </div>
        ) : null}
      </section>

      <section className={SECTION} aria-label="Spoken line">
        <p className={LABEL}>Spoken line</p>
        <div ref={lineBox}>
          <CommitText multiline label="What is said over this shot" value={shot.line} onCommit={(line) => onSet({ line })} placeholder="The narrator's words, or leave empty." />
        </div>
        <label className="grid gap-1 text-xs text-ink-300"><span>Voice for this shot</span>
          <select aria-label="Voice for this shot" value={shot.voice ?? ''} onChange={(e) => onSet({ voice: e.target.value || null })} className="h-11 w-full min-w-0 rounded-lg border border-ink-700 bg-ink-950 px-3 text-sm text-ink-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent md:h-9">
            <option value="">As the film</option>
            {VOICES.map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" disabled={!shot.line.trim() || hearing} onClick={() => void hear()} title="Hear this shot's line, at most 10 seconds" className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-ink-600 px-3 text-sm text-ink-100 hover:border-ink-400 disabled:opacity-40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent md:min-h-9">
            <Volume2 size={16} strokeWidth={1.8} aria-hidden />{hearing ? 'Making the voice…' : 'Hear it'}
          </button>
          {hearing ? <button type="button" onClick={stopHearing} className="inline-flex min-h-11 items-center rounded-lg px-3 text-sm text-ink-300 hover:text-ink-100 md:min-h-9">Stop</button> : null}
        </div>
        {hearNote ? <p role="status" className="text-xs text-accent-warm">{hearNote}</p> : null}
        <p className={`text-xs ${note ? 'text-accent-warm' : 'text-ink-400'}`} role="status">{note ?? (props.trimNeed ? `${needWords(props.trimNeed.seconds, props.trimNeed.spoken)}; the shot is ${shot.seconds} s` : `Fits in ${shot.seconds} s`)}</p>
      </section>

      <section className={SECTION} aria-label="Title">
        <p className={LABEL} id={titleLabel}>Title</p>
        <CommitText label="Title on this shot" value={shot.title?.text ?? ''} onCommit={(text) => onSet({ title: text.trim() ? { text: text.trim(), place: shot.title?.place ?? 'lower' } : null })} placeholder="No title" />
        {shot.title ? (
          <div role="radiogroup" aria-labelledby={titleLabel} className="flex flex-wrap gap-1">
            {TITLE_PLACES.map((p) => (
              <label key={p} className={`inline-flex min-h-11 items-center rounded-md px-2.5 text-xs md:min-h-8 ${shot.title?.place === p ? 'bg-accent/15 text-accent' : 'text-ink-300 hover:bg-ink-800'} focus-within:outline focus-within:outline-2 focus-within:outline-accent`}>
                <input type="radio" name="place" value={p} checked={shot.title?.place === p} onChange={() => shot.title && onSet({ title: { ...shot.title, place: p } })} className="sr-only" />
                {PLACE_NAMES[p]}
              </label>
            ))}
          </div>
        ) : null}
      </section>

      <section className={SECTION} aria-label="Length">
        <p className={LABEL}>Trim</p>
        <div className="grid gap-2">
          {(['start', 'end'] as const).map((edge) => (
            <div key={edge} role="group" aria-label={edge === 'start' ? 'Start of the shot' : 'End of the shot'} className="flex flex-wrap items-center gap-2">
              <span className="w-12 text-xs text-ink-300">{edge === 'start' ? 'Start' : 'End'}</span>
              <button type="button" aria-label={`${edge === 'start' ? 'Start' : 'End'}: shorter`} title="Shorter" onClick={() => trimStep(edge, edge === 'start' ? TRIM_BUTTON_STEP : -TRIM_BUTTON_STEP)} className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-ink-700 px-3 text-sm text-ink-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent md:min-h-9">Shorter</button>
              <button type="button" aria-label={`${edge === 'start' ? 'Start' : 'End'}: longer`} title="Longer" onClick={() => trimStep(edge, edge === 'start' ? -TRIM_BUTTON_STEP : TRIM_BUTTON_STEP)} className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-ink-700 px-3 text-sm text-ink-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent md:min-h-9">Longer</button>
            </div>
          ))}
        </div>
        <p className="text-xs tabular-nums text-ink-300">{shot.seconds} s</p>
        {trimNote ? <p role="status" className="text-xs text-accent-warm">{trimNote}</p> : null}
      </section>

      <section className={SECTION} aria-labelledby={moveName}>
        <p className={LABEL} id={moveName}>Camera</p>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {MOVES.map((m) => (
            <label key={m} className={`grid cursor-pointer gap-1 rounded-lg border p-1.5 text-xs focus-within:outline focus-within:outline-2 focus-within:outline-accent ${shot.move === m ? 'border-accent text-ink-100' : 'border-ink-700 text-ink-300 hover:border-ink-500'}`}>
              <input type="radio" name="move" value={m} checked={shot.move === m} onChange={() => onSet({ move: m })} className="sr-only" />
              <span className="grid aspect-video place-items-center overflow-hidden rounded bg-ink-800">
                <span className="costudio-sample block h-[70%] w-[70%] rounded-sm bg-ink-600" style={{ animationName: SAMPLE_ANIMATION[m] === 'none' ? undefined : SAMPLE_ANIMATION[m], animationDuration: SAMPLE_ANIMATION[m] === 'none' ? undefined : '2.4s' }} aria-hidden />
              </span>
              <span className="truncate">{MOVE_NAMES[m]}</span>
            </label>
          ))}
        </div>
      </section>

      <section className={SECTION} aria-labelledby={cutName}>
        <p className={LABEL} id={cutName}>How the shot begins</p>
        <div className="flex flex-wrap gap-1">
          {CUTS.map((c) => (
            <label key={c} className={`inline-flex min-h-11 items-center rounded-md px-2.5 text-sm md:min-h-8 ${shot.cut === c ? 'bg-accent/15 text-accent' : 'text-ink-300 hover:bg-ink-800'} focus-within:outline focus-within:outline-2 focus-within:outline-accent`}>
              <input type="radio" name="cut" value={c} checked={shot.cut === c} onChange={() => onSet({ cut: c })} className="sr-only" />
              {CUT_NAMES[c]}
            </label>
          ))}
        </div>
      </section>
    </div>
  );
}

/** The note under a line that is longer than its shot, or null when the shot is long enough for its line. */
export function lengthNote(shot: Shot, plan: Plan): string | null {
  const placed = plan.placed.find((p) => p.shot === shot.id);
  // The film was made longer so that this line is not cut: the person is told, and why.
  if (placed?.grown) return 'Longer, so the voice is not cut';
  const last = placed?.words[placed.words.length - 1];
  if (!placed || !last) return null;
  // The line's own length, from its first word to its last: the shot's length is not the line's.
  const spoken = last.end - placed.start;
  if (spoken <= shot.seconds) return null;
  return `${spoken.toFixed(1)} of ${shot.seconds} s: the shot will be longer`;
}
