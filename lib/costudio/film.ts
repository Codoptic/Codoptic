/**
 * Builds the film from the plan. Each shot is rendered to its own cached piece (a still with a smooth camera move or a clip, its
 * titles and captions, and its voice). The pieces are then joined with the cuts and crossfades from timeline.ts, and the music is
 * lowered under the voice and the whole is normalised to -14 LUFS with a true peak under -1 dB. ffmpeg runs with an argument list,
 * never a shell string, and at a low priority.
 *
 * The argument builders are pure and tested. A piece's cache key covers everything that changes it, so changing one shot rebuilds
 * only that shot's piece; the join always runs. A failed or stopped job removes its partial file.
 */
import { createHash } from 'node:crypto';
import { existsSync, promises as fs } from 'node:fs';
import path from 'node:path';
import { ffmpegPath, run } from './exec';
import { place, type Plan, type Spoken } from './timeline';
import { FPS, type Format, type Move, type Project, type Shot } from './types';
import { PAN_ZOOM, ZOOM_RANGE, focusOf } from './camera';
import { TAIL_MOVE, clipTailOf, filmMoveFor } from './clipCamera';
import { FILM_NEEDS_BYTES, freeBytesAt, lowSpaceWordsFor } from './freeSpace';
import { captionCues, captionOptions, frameSize, titleLines, titleWrap } from './overlayRules';
import { drawOverlays, type OverlayJob } from './words';
import { DEFAULT_VOICE, speakLine, voiceFor, voiceOnThisMac, type SpokenFile } from './voice';

export interface PieceOverlay {
  key: string;
  file: string;
  start: number;
  end: number;
  /** Fade in at its start. Off for a karaoke word that follows the one before it, so the caption does not blink. */
  fadeIn?: boolean;
  /** Fade out at its end. Off when the next karaoke word follows at once. */
  fadeOut?: boolean;
}
export interface PieceSpec {
  key: string;
  /** For a clip: its real length in seconds (the frames it kept), and whether its words ask for a steady camera (then the film adds the move). */
  source: { kind: 'still' | 'clip'; file: string; key: string; seconds?: number; steady?: boolean; from?: number };
  /** The piece's place in its shot's camera move (a split shot's second half runs the rest of the move). Absent: the whole shot. */
  part?: { offset: number; of: number };
  move: Move;
  seconds: number;
  width: number;
  height: number;
  /** Where the crop keeps the subject: 0.5, 0.5 is the centre; 0.5, 0.33 keeps a person in the upper third. */
  focus: { x: number; y: number };
  overlays: PieceOverlay[];
  /** The voice file for this shot, or null for a silent shot. */
  voice: string | null;
  draft: boolean;
}

export interface JoinPiece { file: string; seconds: number; start: number; overlap: number; transition?: 'fade' | 'fadeblack' }
/** One shot's spoken line, placed on the film's clock. The voices are mixed in the join, so a line can run on past its shot. */
export interface JoinVoice { file: string; start: number }
export interface JoinInput {
  pieces: JoinPiece[];
  /** The spoken lines, each at its start on the film's clock. */
  voices?: JoinVoice[];
  /** The voice's level: 1 is the level the voice was made at. Absent: 1. */
  voiceLevel?: number;
  music: { file: string; level: number; under?: number } | null;
  /** False only when a measurement needs the mix before loudness normalisation (a single-pass loudnorm changes its gain over time). Absent: true. */
  normalise?: boolean;
  total: number;
  out: string;
  width: number;
  height: number;
  draft: boolean;
  /** The transition at a join that does not name one. */
  transition: 'fade' | 'fadeblack';
}

/** Numbers as ffmpeg should read them: no long tails, no exponent. */
function fmt(value: number): string {
  return String(Math.round(value * 1000) / 1000);
}

const ENCODE_FINAL = ['-c:v', 'libx264', '-preset', 'medium', '-crf', '18'];
const ENCODE_DRAFT = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26'];
const AUDIO_OUT = ['-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-ac', '2'];
const FINISH = ['-pix_fmt', 'yuv420p', '-r', String(FPS), '-movflags', '+faststart'];

/** The ease in and out of a camera move: 0 at the start, 1 at the end, slow at both ends. */
function ease(n: number): string {
  return `(1-cos(PI*on/(${n}-1)))/2`;
}

/**
 * The renderer's version. It is part of every piece's key, so a change to how a move or a caption is drawn makes new pieces rather
 * than reusing old ones.
 */
export const PIECE_VERSION = 6;
const ZOOM_TOP = 1 + ZOOM_RANGE;

/** The zoom and pan expressions for one move. None uses a comma, which ffmpeg's filter syntax would read as a new option. */
function moveExpressions(move: Move, n: number, fx: number, fy: number, part?: { offset: number; of: number }): { z: string; x: string; y: string } {
  const e = moveEase(n, part);
  const panX = `(iw-iw/zoom)*${fx}`;
  const panY = `(ih-ih/zoom)*${fy}`;
  switch (move) {
    case 'pull_out':
      return { z: `${ZOOM_TOP}-${ZOOM_RANGE}*${e}`, x: panX, y: panY };
    case 'pan_right':
      return { z: `${PAN_ZOOM}`, x: `(iw-iw/zoom)*${e}`, y: panY };
    case 'pan_left':
      return { z: `${PAN_ZOOM}`, x: `(iw-iw/zoom)*(1-${e})`, y: panY };
    case 'tilt_down':
      return { z: `${PAN_ZOOM}`, x: panX, y: `(ih-ih/zoom)*${e}` };
    case 'tilt_up':
      return { z: `${PAN_ZOOM}`, x: panX, y: `(ih-ih/zoom)*(1-${e})` };
    case 'push_in':
    default:
      return { z: `1+${ZOOM_RANGE}*${e}`, x: panX, y: panY };
  }
}

/** The ease of a move over a piece. A piece that is part of a longer shot eases over the whole shot, from where it starts. */
function moveEase(n: number, part?: { offset: number; of: number }): string {
  if (!part) return ease(n);
  const off = Math.round(part.offset * FPS);
  const total = Math.max(n, Math.round(part.of * FPS));
  return `(1-cos(PI*min(1,(${off}+on)/(${total}-1))))/2`;
}

/** The ffmpeg arguments for one shot's piece. Pure: no file is read or written here. */
export function pieceArgs(spec: PieceSpec, out: string): string[] {
  const W = spec.width;
  const H = spec.height;
  const sec = fmt(spec.seconds);
  const n = Math.round(spec.seconds * FPS);
  const fx = spec.focus.x;
  const fy = spec.focus.y;
  const inputs: string[] = [];
  const parts: string[] = [];
  const isZoom = spec.source.kind === 'still' && spec.move !== 'hold';
  // A zoom is worked out on a frame four times the size, so it moves in quarter pixels of the frame and does not shiver.
  const UW = W * 4;
  const UH = H * 4;

  if (spec.source.kind === 'still' && !isZoom) {
    inputs.push('-loop', '1', '-framerate', String(FPS), '-t', sec, '-i', spec.source.file);
    parts.push(`[0:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H}:(in_w-${W})*${fx}:(in_h-${H})*${fy},setsar=1,format=yuv420p[base]`);
  } else if (isZoom) {
    const m = moveExpressions(spec.move, n, fx, fy, spec.part);
    inputs.push('-i', spec.source.file);
    parts.push(
      `[0:v]scale=${UW}:${UH}:force_original_aspect_ratio=increase,crop=${UW}:${UH}:(in_w-${UW})*${fx}:(in_h-${UH})*${fy}` +
        `,zoompan=z='${m.z}':x='${m.x}':y='${m.y}':d=${n}:s=${W}x${H}:fps=${FPS},setsar=1,format=yuv420p[base]`,
    );
  } else {
    // A clip is cropped to the frame. A move the person chose runs over the whole shot, as a still's does. A shot longer than its
    // clip is filled: with that move, or, for "Fixed camera", the clip plays as made and its last frame pushes in slowly for the rest.
    inputs.push('-i', spec.source.file);
    // The clip plays from its in-point: a trimmed start or a split's second half begins there, not at the clip's first frame.
    const from = spec.source.from ?? 0;
    const seek = from > 0 ? `trim=start=${fmt(from)},setpts=PTS-STARTPTS,` : '';
    const clipBase = `[0:v]${seek}scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H}:(in_w-${W})*${fx}:(in_h-${H})*${fy},fps=${FPS}`;
    const available = spec.source.seconds === undefined ? undefined : Math.max(0, spec.source.seconds - from);
    const clipSeconds = available;
    const tail = clipSeconds === undefined ? 0 : clipTailOf(clipSeconds, spec.seconds);
    if (clipSeconds !== undefined && tail > 0 && spec.move === 'hold') {
      const cs = fmt(clipSeconds);
      const ts = fmt(tail);
      const m = moveExpressions(TAIL_MOVE, Math.round(tail * FPS), fx, fy);
      parts.push(`${clipBase},split=2[clipMain][clipTail]`);
      parts.push(`[clipMain]trim=duration=${cs},setpts=PTS-STARTPTS[mainClip]`);
      parts.push(
        `[clipTail]tpad=stop_mode=clone:stop_duration=${ts},trim=start=${cs}:duration=${ts},setpts=PTS-STARTPTS,scale=${UW}:${UH}:flags=lanczos` +
          `,zoompan=z='${m.z}':x='${m.x}':y='${m.y}':d=1:s=${W}x${H}:fps=${FPS}[tailClip]`,
      );
      parts.push('[mainClip][tailClip]concat=n=2:v=1:a=0,setsar=1,format=yuv420p[base]');
    } else if (spec.move !== 'hold') {
      const m = moveExpressions(spec.move, n, fx, fy, spec.part);
      parts.push(
        `${clipBase},tpad=stop_mode=clone:stop_duration=${sec},trim=duration=${sec},setpts=PTS-STARTPTS,scale=${UW}:${UH}:flags=lanczos` +
          `,zoompan=z='${m.z}':x='${m.x}':y='${m.y}':d=1:s=${W}x${H}:fps=${FPS},setsar=1,format=yuv420p[base]`,
      );
    } else {
      // Trimmed, or held on its last frame, to the length of the shot.
      parts.push(`${clipBase},tpad=stop_mode=clone:stop_duration=${sec},trim=duration=${sec},setpts=PTS-STARTPTS,setsar=1,format=yuv420p[base]`);
    }
  }

  let last = 'base';
  spec.overlays.forEach((o, i) => {
    const idx = 1 + i;
    const d = Math.min(0.35, (o.end - o.start) / 2);
    inputs.push('-loop', '1', '-framerate', String(FPS), '-t', sec, '-i', o.file);
    let chain = `[${idx}:v]format=rgba`;
    if (o.fadeIn !== false) chain += `,fade=t=in:st=${fmt(o.start)}:d=${fmt(d)}:alpha=1`;
    if (o.fadeOut !== false) chain += `,fade=t=out:st=${fmt(o.end - d)}:d=${fmt(d)}:alpha=1`;
    parts.push(`${chain}[ov${i}]`);
    parts.push(`[${last}][ov${i}]overlay=0:0:enable='between(t,${fmt(o.start)},${fmt(o.end)})'[v${i}]`);
    last = `v${i}`;
  });
  parts.push(`[${last}]null[vout]`);

  const voiceIdx = 1 + spec.overlays.length;
  if (spec.voice) {
    inputs.push('-i', spec.voice);
    parts.push(`[${voiceIdx}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad,atrim=duration=${sec}[aout]`);
  } else {
    inputs.push('-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo');
    parts.push(`[${voiceIdx}:a]atrim=duration=${sec}[aout]`);
  }

  const enc = spec.draft ? ENCODE_DRAFT : ENCODE_FINAL;
  return [
    '-hide_banner', '-nostats', '-y', ...inputs,
    '-filter_complex', parts.join(';'),
    '-map', '[vout]', '-map', '[aout]',
    ...enc, ...FINISH, ...AUDIO_OUT,
    '-t', sec, out,
  ];
}

/** A key for a piece: everything that changes its pixels or sound. The output folder is left out. */
export function pieceKey(spec: PieceSpec): string {
  const shape = {
    v: PIECE_VERSION,
    source: spec.source.key,
    clip: spec.source.seconds ?? null,
    steady: spec.source.steady ?? null,
    from: spec.source.from ?? null,
    part: spec.part ? [fmt(spec.part.offset), fmt(spec.part.of)] : null,
    move: spec.move,
    seconds: spec.seconds,
    size: [spec.width, spec.height],
    focus: [spec.focus.x, spec.focus.y],
    overlays: spec.overlays.map((o) => [o.key, fmt(o.start), fmt(o.end), o.fadeIn !== false, o.fadeOut !== false]),
    voice: spec.voice,
    draft: spec.draft,
  };
  return createHash('sha256').update(JSON.stringify(shape)).digest('hex').slice(0, 32);
}

/**
 * How the music goes down under the voice. The voice is the key: its level above -34 dBFS lowers the music by six to one. Measured
 * on real speech (macOS say, 100 ms windows) the music is 8 dB or more lower in every window with speech, and unchanged in a gap.
 */
export const DUCKING = { threshold: 0.02, ratio: 6, attackMs: 20, releaseMs: 400 } as const;
export function duckingFilter(): string {
  return `sidechaincompress=threshold=${DUCKING.threshold}:ratio=${DUCKING.ratio}:attack=${DUCKING.attackMs}:release=${DUCKING.releaseMs}`;
}

/** The ffmpeg arguments that join the pieces with their cuts and crossfades, and mix the music under the voice. */
export function joinArgs(input: JoinInput): string[] {
  const { pieces, music, total } = input;
  const voices = input.voices ?? [];
  const inputs: string[] = pieces.flatMap((p) => ['-i', p.file]);
  const parts: string[] = [];
  let acc = '0:v';
  let accA = '0:a';
  pieces.forEach((p, k) => {
    if (k === 0) return;
    const vout = `vj${k}`;
    const aout = `aj${k}`;
    if (p.overlap > 0) {
      const t = p.transition ?? input.transition;
      // Both inputs go on one timebase first: a cut before this point leaves the video on ffmpeg's microsecond timebase, and xfade refuses two.
      parts.push(`[${acc}]settb=1/90000[xa${k}];[${k}:v]settb=1/90000[xb${k}];[xa${k}][xb${k}]xfade=transition=${t}:duration=${fmt(p.overlap)}:offset=${fmt(p.start)}[${vout}]`);
      parts.push(`[${accA}][${k}:a]acrossfade=d=${fmt(p.overlap)}:c1=tri:c2=tri[${aout}]`);
    } else {
      parts.push(`[${acc}][${k}:v]concat=n=2:v=1:a=0[${vout}]`);
      parts.push(`[${accA}][${k}:a]concat=n=2:v=0:a=1[${aout}]`);
    }
    acc = vout;
    accA = aout;
  });
  parts.push(`[${acc}]format=yuv420p,fps=${FPS}[vout]`);
  parts.push(`[${accA}]aformat=sample_fmts=fltp:channel_layouts=stereo[va]`);
  const lengthSec = fmt(total);
  const loudness = input.normalise === false ? 'anull' : 'loudnorm=I=-14:TP=-1.5:LRA=11';
  // The spoken lines: each is delayed to its start and mixed over the silent picture track. A line may run past its shot.
  // Two mixes are made from the same lines: the music ducks under the voice at its own level, and the voice is mixed at the
  // voice level. So the voice level changes the voice against the music, and does not also change how far the music ducks.
  let speech = 'va';
  let key = 'va';
  if (voices.length > 0) {
    const level = input.voiceLevel ?? 1;
    // Without music there is nothing to duck under, so the lines are mixed once.
    const twice = music !== null;
    const keyIns: string[] = twice ? ['[vkA]'] : [];
    const outIns: string[] = [twice ? '[voA]' : '[va]'];
    if (twice) parts.push('[va]asplit=2[vkA][voA]');
    voices.forEach((v, k) => {
      const index = pieces.length + k;
      inputs.push('-i', v.file);
      const ms = Math.max(0, Math.round(v.start * 1000));
      const from = `[${index}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo`;
      if (twice) {
        parts.push(`${from},asplit=2[vk${k}s][vo${k}s]`);
        parts.push(`[vk${k}s]adelay=${ms}:all=1[vk${k}]`);
        parts.push(`[vo${k}s]volume=${fmt(level)},adelay=${ms}:all=1[vo${k}]`);
        keyIns.push(`[vk${k}]`);
        outIns.push(`[vo${k}]`);
      } else {
        parts.push(`${from},volume=${fmt(level)},adelay=${ms}:all=1[vo${k}]`);
        outIns.push(`[vo${k}]`);
      }
    });
    if (twice) {
      parts.push(`${keyIns.join('')}amix=inputs=${voices.length + 1}:duration=first:dropout_transition=0:normalize=0[speechKey]`);
      key = 'speechKey';
    }
    parts.push(`${outIns.join('')}amix=inputs=${voices.length + 1}:duration=first:dropout_transition=0:normalize=0[speechOut]`);
    speech = 'speechOut';
  }
  if (music) {
    // The music loops and is cut to the film, so its input follows the voices and has the next index.
    inputs.push('-stream_loop', '-1', '-i', music.file);
    const mi = pieces.length + voices.length;
    parts.push(`[${mi}:a]atrim=0:${lengthSec},asetpts=N/SR/TB,afade=t=in:st=0:d=1,afade=t=out:st=${fmt(Math.max(0, total - 2))}:d=2,volume=${fmt(music.level * 0.6)}[mu]`);
    // The key and the mixed voice are one stream when there are no lines: split it so each is used once.
    const split = key === speech;
    if (split) parts.push(`[${key}]asplit=2[va1][va2]`);
    parts.push(`[mu][${split ? 'va1' : key}]${duckingFilter()}[duck]`);
    let under = 'duck';
    if (music.under !== undefined && music.under !== 1) {
      parts.push(`[duck]volume=${fmt(music.under)}[duckU]`);
      under = 'duckU';
    }
    parts.push(`[${split ? 'va2' : speech}][${under}]amix=inputs=2:duration=first:normalize=0[mix]`);
    parts.push(`[mix]${loudness}[aout]`);
  } else {
    // A film with no voice and no music is digital silence, and loudnorm turns silence into NaN (the encoder then fails on short films).
    parts.push(`[${speech}]${voices.length === 0 ? 'anull' : loudness}[aout]`);
  }
  const enc = input.draft ? ENCODE_DRAFT : ENCODE_FINAL;
  return [
    '-hide_banner', '-nostats', '-y', ...inputs,
    '-filter_complex', parts.join(';'),
    '-map', '[vout]', '-map', '[aout]',
    ...enc, ...FINISH, ...AUDIO_OUT,
    '-t', lengthSec, input.out,
  ];
}

/** The time reached, in seconds, from one line of ffmpeg's -progress output. Null for any other line. */
export function parseProgress(line: string): number | null {
  const m = /^out_time_us=(\d+)$/.exec(line.trim());
  return m ? Number(m[1]) / 1e6 : null;
}

export interface JobOptions {
  /** The length the job should reach, so progress can be a fraction. */
  totalSeconds: number;
  onProgress?: (fraction: number) => void;
  /** Stop when no progress has come for this many milliseconds. */
  idleMs?: number;
  signal?: AbortSignal;
}

export class FilmJobError extends Error {
  constructor(message: string, public readonly kind: 'failed' | 'stalled' | 'stopped') {
    super(message);
    this.name = 'FilmJobError';
  }
}

/**
 * Runs one ffmpeg job with progress. The output is written to a partial file and renamed only when ffmpeg succeeds. On failure, a
 * stall or a stop, the partial file is removed.
 */
export async function runFfmpegJob(args: string[], outFile: string, opts: JobOptions): Promise<void> {
  const partial = outFile.replace(/(\.[^./]+)$/, '.part$1');
  const full = [...args.slice(0, -1), '-progress', 'pipe:1', '-loglevel', 'error', partial];
  let stderrTail = '';
  try {
    const r = await run(ffmpegPath(), full, {
      nice: true,
      idleMs: opts.idleMs ?? 180_000,
      signal: opts.signal,
      onStdout: (text) => {
        for (const line of text.split('\n')) {
          const t = parseProgress(line);
          if (t !== null && opts.totalSeconds > 0) {
            opts.onProgress?.(Math.min(1, t / opts.totalSeconds));
          }
        }
      },
      onStderr: (text) => {
        stderrTail = (stderrTail + text).slice(-2000);
      },
    });
    if (opts.signal?.aborted) throw new FilmJobError('Stopped.', 'stopped');
    if (r.idled) throw new FilmJobError('The film stopped moving forward for a long time, so it was stopped. Try again, or make a draft first.', 'stalled');
    if (r.code !== 0) throw new FilmJobError(`ffmpeg could not make the film: ${stderrTail.trim().split('\n').slice(-3).join(' ') || 'no detail'}`, 'failed');
    await fs.rename(partial, outFile);
  } catch (err) {
    await fs.rm(partial, { force: true });
    throw err;
  }
}

export interface FilmInput {
  project: Project;
  format: Format;
  draft: boolean;
  /** Where a project's stored file is. Null when it is missing. */
  assetPath: (id: string) => string | null;
  /** The folder for everything this film makes: speech, overlays, pieces and the film itself. */
  workDir: string;
  /** The music file for a film of this length (bed.ts makes a composed bed again when the length moved). Absent: the stored file. */
  bed?: (seconds: number) => Promise<string | null>;
}

export interface FilmResult {
  file: string;
  plan: Plan;
  bytes: number;
  pieces: { shot: string; key: string; reused: boolean }[];
  timings: { speechMs: number; overlaysMs: number; piecesMs: number; joinMs: number; totalMs: number };
}

export interface RenderOptions extends Omit<JobOptions, 'totalSeconds'> {
  /** For a measurement only: the film's mix before loudness normalisation, in a file of its own. The product never sets it. */
  normalise?: boolean;
  /** Called with the job's name and its fraction, from 0 to 1. */
  onStep?: (says: string, fraction: number | null) => void;
  /** The free bytes where the film is made. Read from the disk when absent. */
  freeBytes?: (dir: string) => Promise<number | null>;
}

/** Makes one film for one format, from the project as it is now. */
export async function renderFilm(input: FilmInput, opts: RenderOptions = {}): Promise<FilmResult> {
  const t0 = Date.now();
  const { project, format, draft, workDir } = input;
  const { width: W, height: H } = frameSize(format, draft);
  // Room is checked before anything is written, so a full disk refuses the film in words and keeps the last one.
  const low = lowSpaceWordsFor(await (opts.freeBytes ?? freeBytesAt)(workDir), FILM_NEEDS_BYTES);
  if (low) throw new FilmJobError(low, 'failed');
  await fs.mkdir(path.join(workDir, 'pieces'), { recursive: true });
  await fs.mkdir(path.join(workDir, 'overlays'), { recursive: true });
  await fs.mkdir(path.join(workDir, 'films'), { recursive: true });
  ffmpegPath();

  // 1. The narrator, one line per shot. Their real lengths decide the plan.
  const tSpeech = Date.now();
  const spoken: Spoken = {};
  const voiceFiles: Record<string, SpokenFile> = {};
  if (project.voice.on) {
    for (const shot of project.shots) {
      const line = shot.line.trim();
      if (!line) continue;
      opts.onStep?.(`Speaking shot "${shot.name}"`, null);
      // A film from another Mac may name a voice this Mac does not have: that line uses the default voice, and the person is told.
      const wanted = voiceFor(shot.voice ?? project.voice.name);
      const usable = (await voiceOnThisMac(wanted)) ? wanted : DEFAULT_VOICE;
      if (usable !== wanted) opts.onStep?.(`The voice ${wanted} is not on this Mac, so ${DEFAULT_VOICE} speaks "${shot.name}".`, null);
      const made = await speakLine(line, { voice: usable, rate: project.voice.rate, cacheDir: workDir, signal: opts.signal });
      voiceFiles[shot.id] = made;
      spoken[shot.id] = { seconds: made.seconds, words: made.words };
    }
  }
  const plan = place(project, spoken);
  const speechMs = Date.now() - tSpeech;

  // 2. Titles and captions, drawn once for the whole film.
  const tOverlays = Date.now();
  const overlays = new Map<string, { file: string; start: number; end: number; key: string; fadeIn?: boolean; fadeOut?: boolean }[]>();
  const allWords = plan.placed.flatMap((p) => p.words);
  const jobs: OverlayJob[] = [];
  const titleOverlaySize = { format, width: W, height: H, brand: project.brand };
  for (const p of plan.placed) {
    const shot = project.shots.find((s) => s.id === p.shot);
    if (!shot) continue;
    const list: { file: string; start: number; end: number; key: string; fadeIn?: boolean; fadeOut?: boolean }[] = [];
    if (shot.title && shot.title.text.trim()) {
      const lines = titleOf(shot, format);
      const job: OverlayJob = { file: '', kind: 'title', title: { lines, place: shot.title.place } };
      const key = overlayKey(job, titleOverlaySize);
      job.file = path.join(workDir, 'overlays', `${key}.png`);
      const start = Math.min(0.4, p.seconds / 4);
      list.push({ file: job.file, start, end: Math.max(start + 0.5, p.seconds - 0.4), key });
      jobs.push(job);
    }
    if (project.captions.on && allWords.length > 0) {
      // The words that fall in this shot, whichever shot their line began in: a line that runs on is captioned where it is heard.
      const heard = allWords.filter((w) => w.start >= p.start - 1e-6 && w.start < p.start + p.seconds - 1e-6);
      const rel = heard.map((w) => ({ text: w.text, start: w.start - p.start, end: w.end - p.start }));
      const cues = captionCues(rel, captionOptions(format, project.captions.style));
      cues.forEach((cue, i) => {
        const job: OverlayJob = { file: '', kind: 'caption', caption: { cue, style: project.captions.style } };
        const key = overlayKey(job, titleOverlaySize);
        job.file = path.join(workDir, 'overlays', `${key}.png`);
        // A caption fades only where it appears and where it goes; a karaoke word that follows at once is a continuation.
        const before = cues[i - 1];
        const after = cues[i + 1];
        const fadeIn = !before || before.end < cue.start - 0.01;
        const fadeOut = !after || after.start > cue.end + 0.01;
        list.push({ file: job.file, start: cue.start, end: cue.end, key, fadeIn, fadeOut });
        jobs.push(job);
      });
    }
    overlays.set(p.shot, list);
  }
  const missing = jobs.filter((j) => !fileExistsSync(j.file));
  if (missing.length > 0) {
    opts.onStep?.('Drawing titles and captions', null);
    await drawOverlays(missing, { format, width: W, height: H, brand: project.brand });
  }
  const overlaysMs = Date.now() - tOverlays;

  // 3. One piece per shot, reused when nothing about it has changed.
  const tPieces = Date.now();
  const pieces: { shot: string; key: string; reused: boolean }[] = [];
  const joinPieces: JoinPiece[] = [];
  for (const [i, p] of plan.placed.entries()) {
    const shot = project.shots.find((s) => s.id === p.shot)!;
    const source = pictureOf(shot, input.assetPath);
    if (!source) throw new FilmJobError(`Shot "${shot.name}" has no picture yet. Add a still or a clip for it.`, 'failed');
    const focus = focusOf(project, shot);
    const spec: PieceSpec = {
      key: '',
      source,
      // A clip made with a steady camera gets the chosen move here; an older clip already has its move in its words (filmMoveFor).
      move: filmMoveFor(shot.move, source.kind === 'clip' ? { steady: source.steady === true } : null),
      seconds: p.seconds,
      part: shot.part,
      width: W,
      height: H,
      focus,
      overlays: (overlays.get(p.shot) ?? []).map((o) => ({ key: o.key, file: o.file, start: o.start, end: o.end, fadeIn: o.fadeIn, fadeOut: o.fadeOut })),
      // The voice is mixed in the join (see joinArgs), so a line can run on past its shot.
      voice: null,
      draft,
    };
    spec.key = pieceKey(spec);
    const out = path.join(workDir, 'pieces', `${spec.key}.mp4`);
    const reused = fileExistsSync(out);
    if (!reused) {
      opts.onStep?.(`Making shot ${i + 1} of ${plan.placed.length}`, i / plan.placed.length);
      await runFfmpegJob(pieceArgs(spec, out), out, { totalSeconds: p.seconds, idleMs: opts.idleMs, signal: opts.signal });
    }
    pieces.push({ shot: shot.id, key: spec.key, reused });
    joinPieces.push({ file: out, seconds: p.seconds, start: p.start, overlap: p.overlap, transition: transitionOf(shot.cut) });
  }
  const piecesMs = Date.now() - tPieces;

  // 4. Join the pieces and mix in the music.
  const tJoin = Date.now();
  const musicFile = input.bed ? await input.bed(plan.total) : project.music.asset ? input.assetPath(project.music.asset) : null;
  const raw = opts.normalise === false ? '-raw' : '';
  const film = path.join(workDir, 'films', `${project.id}-${format.replace(':', 'x')}-${draft ? 'draft' : 'final'}${raw}.mp4`);
  opts.onStep?.(draft ? 'Joining the draft' : 'Joining the film', 0);
  await runFfmpegJob(
    joinArgs({
      pieces: joinPieces,
      voices: plan.placed.flatMap((p) => (p.speech !== undefined && voiceFiles[p.shot] ? [{ file: voiceFiles[p.shot]!.file, start: p.speech }] : [])),
      voiceLevel: project.voice.level ?? 1,
      music: musicFile ? { file: musicFile, level: project.music.level, under: project.music.under ?? 1 } : null,
      normalise: opts.normalise !== false,
      total: plan.total,
      out: film,
      width: W,
      height: H,
      draft,
      transition: 'fade',
    }),
    film,
    { totalSeconds: plan.total, idleMs: opts.idleMs, signal: opts.signal, onProgress: (f) => opts.onStep?.('Joining the film', f) },
  );
  const joinMs = Date.now() - tJoin;
  const bytes = (await fs.stat(film)).size;
  return { file: film, plan, bytes, pieces, timings: { speechMs, overlaysMs, piecesMs, joinMs, totalMs: Date.now() - t0 } };
}

function titleOf(shot: Shot, format: Format): string[] {
  return titleLines(shot.title?.text ?? '', titleWrap(format));
}

function overlayKey(job: OverlayJob, o: { format: Format; width: number; height: number }): string {
  return createHash('sha256').update(JSON.stringify([job, o.width, o.height, o.format])).digest('hex').slice(0, 32);
}

function transitionOf(cut: Shot['cut']): 'fade' | 'fadeblack' {
  return cut === 'fade_black' ? 'fadeblack' : 'fade';
}

/** The picture a shot uses: its chosen clip, else its chosen still. Null when neither is there. */
export function pictureOf(shot: Shot, assetPath: (id: string) => string | null): PieceSpec['source'] | null {
  const pick = (takeId: string | null) => (takeId ? shot.takes.find((t) => t.id === takeId) ?? null : null);
  const clip = pick(shot.clip);
  const still = pick(shot.still);
  const take = clip ?? still;
  if (!take) return null;
  const file = assetPath(take.asset);
  if (!file) return null;
  return take.kind === 'clip' ? { kind: 'clip', file, key: take.asset, seconds: take.seconds, steady: take.camera === 'steady', from: take.trimFrom ?? 0 } : { kind: take.kind, file, key: take.asset };
}

function fileExistsSync(file: string): boolean {
  return existsSync(file);
}
