/**
 * Composes a soft music bed by code: a pad, a felt-piano pluck, a round bass and, for the brighter moods, a very soft shaker. Pure
 * and deterministic: the same mood, length, seed and cuts give the same samples, and nothing reads the clock or a random source.
 *
 * The bed is made to the film's exact length: the bars are stretched a little so the last chord (always the home chord) ends at
 * `seconds`, with a ring-out rather than a loop seam. Chord changes move onto a sixteenth-note point near a shot's start when that
 * costs under 0.3 s. The work is done in half-second blocks (composeSteps), so a server request can yield between them.
 */
import { MUSIC_MOODS, type MusicMood } from './types';

export { MUSIC_MOODS, type MusicMood };

export const SAMPLE_RATE = 48000;
export const MAX_SECONDS = 600;
/** How far a chord change may move from its bar line to meet a shot's start. */
const SNAP_SECONDS = 0.3;
/** Loudness target by RMS, and the true-ish peak ceiling (about -1.5 dBFS). */
const TARGET_RMS = 0.108;
const PEAK_CEILING = 0.84;
/** The ring-out at the end: the home chord fades over this many seconds. */
const RING_OUT = 2.4;
const BLOCK = SAMPLE_RATE / 2;

export interface Chord { root: number; minor: boolean }
interface MoodSpec {
  /** Pitch class of the key's tonic (C = 0). */
  tonic: number;
  tempo: number;
  /** Eight bars. The last one is the home chord, so a bed of any length ends on it. */
  chords: Chord[];
  /** Pattern of voices for the piano's steps through each bar (0 low, 1 middle, 2 high). */
  pattern: number[];
  /** Piano steps per bar. */
  steps: number;
  /** Bass hits per bar. */
  bass: number;
  shaker: boolean;
  /** Piano and pad levels, a feel for each mood. */
  piano: number;
  pad: number;
}

const maj = (root: number): Chord => ({ root, minor: false });
const min = (root: number): Chord => ({ root, minor: true });

const SPECS: Record<MusicMood, MoodSpec> = {
  warm: { tonic: 0, tempo: 76, chords: [maj(0), min(9), maj(5), maj(7), maj(0), min(4), min(9), maj(0)], pattern: [0, 1, 2, 1, 0, 1, 2, 1], steps: 8, bass: 1, shaker: false, piano: 0.5, pad: 0.16 },
  bright: { tonic: 7, tempo: 104, chords: [maj(7), min(4), maj(0), maj(2), maj(7), maj(0), maj(2), maj(7)], pattern: [0, 2, 1, 2, 0, 2, 1, 2], steps: 8, bass: 2, shaker: true, piano: 0.55, pad: 0.13 },
  calm: { tonic: 5, tempo: 66, chords: [maj(5), min(2), maj(10), maj(0), maj(5), min(9), min(7), maj(5)], pattern: [0, 1, 2, 1], steps: 4, bass: 1, shaker: false, piano: 0.42, pad: 0.18 },
  driving: { tonic: 9, tempo: 118, chords: [min(9), maj(5), maj(0), maj(7), min(9), maj(5), maj(7), min(9)], pattern: [0, 1, 2, 1, 0, 2, 1, 2], steps: 8, bass: 2, shaker: true, piano: 0.5, pad: 0.12 },
  tender: { tonic: 3, tempo: 70, chords: [maj(3), min(0), maj(8), maj(10), maj(3), min(5), maj(10), maj(3)], pattern: [0, 1, 2, 1], steps: 4, bass: 1, shaker: false, piano: 0.4, pad: 0.17 },
};

/** Left and right channels, each of the same length. */
export type StereoBed = [Float32Array, Float32Array];

export interface ScoreOptions {
  mood: MusicMood;
  seconds: number;
  seed: number;
  /** Where the shots start, in seconds. Chord changes may move to meet them. */
  cuts?: number[];
}

/** Mulberry32: a small seeded generator. The same seed always gives the same numbers. */
function generator(seed: number): () => number {
  let a = (Math.trunc(seed) ^ 0x9e3779b9) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A fixed noise value for a sample index: no state, so any block can be rendered on its own. */
function noiseAt(index: number, salt: number): number {
  let x = Math.imul(index ^ salt, 0x85ebca6b);
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35);
  x ^= x >>> 16;
  return (x >>> 0) / 2147483648 - 1;
}

const midiOf = (pc: number, low: number, high: number): number[] => {
  const out: number[] = [];
  for (let m = low; m <= high; m++) if (((m % 12) + 12) % 12 === pc) out.push(m);
  return out;
};

/**
 * Three voices for a chord, moved as little as possible from the last chord. A voice never jumps more than a fifth (seven
 * semitones) when a voicing that does not exist is the only way to keep the chord; the nearest voicing is used then.
 */
export function voiceChord(prev: number[], chord: Chord): number[] {
  const pcs = [chord.root, (chord.root + (chord.minor ? 3 : 4)) % 12, (chord.root + 7) % 12];
  const orders = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
  let best: number[] | null = null;
  let bestCost = Infinity;
  for (const order of orders) {
    const voices = order.map((pcIndex, voice) => {
      const pc = pcs[pcIndex]!;
      const target = prev[voice]!;
      let pick = target;
      let pickDist = Infinity;
      for (const m of midiOf(pc, 48, 67)) {
        const d = Math.abs(m - target);
        if (d < pickDist) {
          pick = m;
          pickDist = d;
        }
      }
      return pick;
    });
    const jump = voices.reduce((mx, v, i) => Math.max(mx, Math.abs(v - prev[i]!)), 0);
    const cost = voices.reduce((sum, v, i) => sum + Math.abs(v - prev[i]!), 0) + (jump > 7 ? 100 : 0);
    if (cost < bestCost) {
      bestCost = cost;
      best = voices;
    }
  }
  return [...best!].sort((a, b) => a - b);
}

interface Segment { start: number; end: number; chord: Chord; voices: number[] }

/** The eight chords of a mood, and its home chord's pitch class. Exported for tests and for the voice-leading check. */
export const chordsOf = (mood: MusicMood): Chord[] => SPECS[mood].chords;
export const tonicOf = (mood: MusicMood): number => SPECS[mood].tonic;

/** Bars of equal length that fill `seconds` exactly, with chord changes moved to a sixteenth-note point near a shot start. */
export function segmentsOf(mood: MusicMood, seconds: number, cuts: number[]): Segment[] {
  const spec = SPECS[mood];
  const barNominal = (4 * 60) / spec.tempo;
  const n = Math.max(2, Math.round(seconds / barNominal));
  const bar = seconds / n;
  const grid = bar / 16;
  const boundaries = Array.from({ length: n + 1 }, (_, j) => j * bar);
  const sorted = cuts.filter((c) => Number.isFinite(c) && c > 0 && c < seconds).sort((a, b) => a - b);
  for (let j = 1; j < n; j++) {
    const b = boundaries[j]!;
    let nearest: number | null = null;
    for (const c of sorted) if (nearest === null || Math.abs(c - b) < Math.abs(nearest - b)) nearest = c;
    if (nearest === null) continue;
    const snapped = Math.round(nearest / grid) * grid;
    const moved = Math.abs(snapped - b) < SNAP_SECONDS;
    const fits = snapped > boundaries[j - 1]! + bar / 4 && snapped < boundaries[j + 1]! - bar / 4;
    if (moved && fits) boundaries[j] = snapped;
  }
  const chords: Chord[] = Array.from({ length: n }, (_, j) => spec.chords[(((j - (n - 1) + 7) % 8) + 8) % 8]!);
  const out: Segment[] = [];
  let voices = [53, 57, 60];
  for (let j = 0; j < n; j++) {
    voices = voiceChord(voices, chords[j]!);
    out.push({ start: j === 0 ? 0 : boundaries[j]!, end: j === n - 1 ? seconds : boundaries[j + 1]!, chord: chords[j]!, voices });
  }
  return out;
}

type Event =
  | { kind: 'pad'; n0: number; n1: number; f: number; amp: number; detune: number; lfo: number; ph: number }
  | { kind: 'pluck'; n0: number; n1: number; f: number; amp: number }
  | { kind: 'bass'; n0: number; n1: number; f: number; amp: number }
  | { kind: 'hit'; n0: number; n1: number; amp: number; salt: number };

interface Plan {
  total: number;
  events: Event[];
  /** The time the other layers come in, and the time the last chord thins them out. */
  layerAt: number;
  thinAt: number;
  seed: number;
}

const hz = (midi: number) => 440 * Math.pow(2, (midi - 69) / 12);
const smooth = (x: number) => {
  const c = Math.min(1, Math.max(0, x));
  return c * c * (3 - 2 * c);
};

/** Everything the bed plays, with its place in samples. The random numbers are drawn in a fixed order, so a seed always gives one plan. */
export function planScore(opts: ScoreOptions): Plan {
  const spec = SPECS[opts.mood];
  const seconds = opts.seconds;
  const total = Math.round(seconds * SAMPLE_RATE);
  const rand = generator(opts.seed);
  const segs = segmentsOf(opts.mood, seconds, opts.cuts ?? []);
  // The layers come in at the second shot: the starts are the first shot at 0 and every cut after it, in order.
  const starts = [...new Set([0, ...(opts.cuts ?? []).filter((c) => c > 0 && c < seconds)])].sort((a, b) => a - b);
  const layerAt = Math.min(Math.max(starts[1] ?? seconds * 0.3, seconds * 0.1), seconds * 0.7);
  const thinAt = segs[segs.length - 1]!.start;
  const events: Event[] = [];
  const at = (t: number) => Math.round(t * SAMPLE_RATE);
  const lfoRate = 0.05 + rand() * 0.04;
  const bar = seconds / segs.length;
  const stepsPerSeg = spec.steps;

  for (const seg of segs) {
    const len = seg.end - seg.start;
    // Pad: each voice swells in and out with its chord, a little detuned, with a slow movement in its upper partials.
    seg.voices.forEach((midi, v) => {
      events.push({
        kind: 'pad',
        n0: at(seg.start),
        n1: at(Math.min(seconds, seg.end + 0.6)),
        f: hz(midi),
        amp: spec.pad / (v === 1 ? 1.1 : 1) * (0.92 + rand() * 0.16),
        detune: 0.0018 + rand() * 0.0022,
        lfo: lfoRate * (0.8 + rand() * 0.4),
        ph: rand() * Math.PI * 2,
      });
    });
    // Piano: a pattern through the chord's three voices, one octave up, humanised in timing and loudness.
    const step = len / stepsPerSeg;
    const reverse = rand() < 0.3;
    for (let k = 0; k < stepsPerSeg; k++) {
      const pi = spec.pattern[(reverse ? stepsPerSeg - 1 - k : k) % spec.pattern.length]!;
      const midi = seg.voices[pi]! + 12;
      const t = seg.start + k * step + (rand() - 0.5) * 0.024;
      const accent = k === 0 ? 1 : 0.7;
      events.push({ kind: 'pluck', n0: at(t), n1: at(t + 3.4), f: hz(midi), amp: spec.piano * accent * (0.85 + rand() * 0.3) });
    }
    // Bass: the chord's root, in the octave under the voices.
    const root = seg.voices[0]! - 12;
    for (let b = 0; b < spec.bass; b++) {
      const t = seg.start + (len * b) / spec.bass + (rand() - 0.5) * 0.012;
      events.push({ kind: 'bass', n0: at(t), n1: at(Math.min(seconds, t + len / spec.bass + 0.3)), f: hz(root - 12 + (b === 1 ? 7 : 0)), amp: 0.15 * (0.9 + rand() * 0.2) });
    }
  }
  // Shaker: sixteenth notes, the offbeats a touch louder, very soft.
  if (spec.shaker) {
    const salt = Math.trunc(rand() * 0x7fffffff);
    const hits = Math.round(seconds / bar) * 8;
    for (let h = 0; h < hits; h++) {
      const t = (h * seconds) / hits + (rand() - 0.5) * 0.008;
      events.push({ kind: 'hit', n0: at(t), n1: at(t + 0.07), amp: (h % 2 === 1 ? 0.016 : 0.01) * (0.85 + rand() * 0.3), salt: salt + h });
    }
  }
  return { total, events, layerAt, thinAt, seed: opts.seed };
}

/** The level of the layers over time: the pad from the start, the rest from the second shot, and the last chord thins them out. */
function gates(plan: Plan, t: number) {
  const up = smooth((t - plan.layerAt) / 1.5);
  const thin = smooth((t - plan.thinAt) / 1.5);
  return { piano: up * (1 - 0.7 * thin), bass: up * (1 - 0.35 * thin), hit: up * (1 - thin) };
}

const WAVE_SECONDS = 3.6;
const PARTIALS = [1, 2, 3, 4];
const PARTIAL_AMP = [1, 0.32, 0.12, 0.05];
const PARTIAL_DECAY = [0.7, 1.1, 1.8, 2.8];

/** One felt-piano pluck: four decaying partials, the upper ones dying first, cached per pitch. Built by recurrence, so no sample calls sin or exp. */
function pluckWave(f: number, cache: Map<number, Float32Array>): Float32Array {
  const key = Math.round(f * 100);
  const hit = cache.get(key);
  if (hit) return hit;
  const len = Math.round(WAVE_SECONDS * SAMPLE_RATE);
  const out = new Float32Array(len);
  let norm = 0;
  for (const a of PARTIAL_AMP) norm += a;
  for (let k = 0; k < PARTIALS.length; k++) {
    // Each partial is a rotating phasor that shrinks a little each sample: the sine and the decay are both kept by recurrence.
    const w = (2 * Math.PI * f * PARTIALS[k]!) / SAMPLE_RATE;
    const cw = Math.cos(w);
    const sw = Math.sin(w);
    const decay = Math.exp(-PARTIAL_DECAY[k]! / SAMPLE_RATE);
    const gain = PARTIAL_AMP[k]! / norm;
    let c = 1;
    let s = 0;
    let env = 1;
    for (let n = 0; n < len; n++) {
      out[n]! += gain * env * s;
      const nc = c * cw - s * sw;
      s = s * cw + c * sw;
      c = nc;
      env *= decay;
    }
  }
  for (let n = 0; n < len; n++) {
    const t = n / SAMPLE_RATE;
    const attack = Math.min(1, t / 0.004);
    const tail = Math.min(1, (len - n) / (0.4 * SAMPLE_RATE));
    out[n] = out[n]! * attack * tail;
  }
  cache.set(key, out);
  return out;
}

/** Adds the events that touch [from, to) into the two channels. Pure per block: no state is kept between blocks. */
function renderRange(plan: Plan, L: Float32Array, R: Float32Array, from: number, to: number, cache: Map<number, Float32Array>): void {
  for (const e of plan.events) {
    if (e.n1 <= from || e.n0 >= to) continue;
    const a = Math.max(from, e.n0);
    const b = Math.min(to, e.n1);
    if (e.kind === 'pad') {
      const w = 2 * Math.PI * e.f / SAMPLE_RATE;
      const lw = 2 * Math.PI * e.lfo / SAMPLE_RATE;
      const attackN = 1.4 * SAMPLE_RATE;
      const releaseN = 0.9 * SAMPLE_RATE;
      for (let n = a; n < b; n++) {
        const env = smooth((n - e.n0) / attackN) * smooth((e.n1 - n) / releaseN);
        const phase = w * (n - e.n0);
        const shimmer = 0.75 + 0.25 * Math.sin(lw * (n - e.n0) + e.ph);
        const tone = Math.sin(phase) + 0.2 * shimmer * Math.sin(2 * phase) + 0.07 * shimmer * Math.sin(3 * phase);
        const detuned = 0.5 * (Math.sin(phase * (1 + e.detune)) + Math.sin(phase * (1 - e.detune)));
        const v = e.amp * env * (0.6 * tone + 0.4 * detuned);
        L[n]! += v * 0.92;
        R[n]! += v * 1.08 * 0.95;
      }
    } else if (e.kind === 'pluck') {
      const wave = pluckWave(e.f, cache);
      for (let n = a; n < b; n++) {
        const k = n - e.n0;
        const gate = gates(plan, n / SAMPLE_RATE).piano;
        const v = wave[k]! * e.amp * gate;
        L[n]! += v * 0.95;
        R[n]! += v * 1.05;
      }
    } else if (e.kind === 'bass') {
      const w = 2 * Math.PI * e.f / SAMPLE_RATE;
      for (let n = a; n < b; n++) {
        const t = (n - e.n0) / SAMPLE_RATE;
        const env = Math.min(1, t / 0.02) * Math.exp(-0.9 * t) * smooth((e.n1 - n) / (0.25 * SAMPLE_RATE));
        const phase = w * (n - e.n0);
        const v = e.amp * env * gates(plan, n / SAMPLE_RATE).bass * (Math.sin(phase) + 0.25 * Math.sin(2 * phase) + 0.08 * Math.sin(3 * phase));
        L[n]! += v;
        R[n]! += v;
      }
    } else {
      for (let n = a; n < b; n++) {
        const t = (n - e.n0) / SAMPLE_RATE;
        const env = Math.exp(-t * 110);
        const v = e.amp * env * gates(plan, n / SAMPLE_RATE).hit * (noiseAt(n, e.salt) - noiseAt(n - 1, e.salt));
        L[n]! += v * 0.9;
        R[n]! += v * 1.1;
      }
    }
  }
}

/** A small stereo reverb: four combs with damping, then two all-passes, each channel with its own offset. Carries state between blocks. */
class Reverb {
  private combs: { buf: Float32Array; i: number; store: number }[][] = [];
  private allpass: { buf: Float32Array; i: number }[][] = [];
  constructor() {
    const combLengths = [1193, 1270, 1365, 1450];
    const apLengths = [605, 480];
    for (const spread of [0, 23]) {
      this.combs.push(combLengths.map((n) => ({ buf: new Float32Array(n + spread), i: 0, store: 0 })));
      this.allpass.push(apLengths.map((n) => ({ buf: new Float32Array(n + spread), i: 0 })));
    }
  }
  /** Writes the reverb of the mono input for the block into the two output arrays (length of the block). */
  block(input: Float32Array, outL: Float32Array, outR: Float32Array): void {
    for (let c = 0; c < 2; c++) {
      const out = c === 0 ? outL : outR;
      for (let n = 0; n < input.length; n++) {
        const x = input[n]! * 0.12;
        let acc = 0;
        for (const comb of this.combs[c]!) {
          const y = comb.buf[comb.i]!;
          comb.store = y * 0.75 + comb.store * 0.25;
          comb.buf[comb.i] = x + comb.store * 0.84;
          comb.i = (comb.i + 1) % comb.buf.length;
          acc += y;
        }
        for (const ap of this.allpass[c]!) {
          const buf = ap.buf[ap.i]!;
          const y = -acc + buf;
          ap.buf[ap.i] = acc + buf * 0.5;
          ap.i = (ap.i + 1) % ap.buf.length;
          acc = y;
        }
        out[n] = acc;
      }
    }
  }
}

/** Runs the composition in blocks, yielding after each: the caller decides whether to wait. Returns the stereo samples. */
export function* composeSteps(opts: ScoreOptions): Generator<number, StereoBed, void> {
  if (!MUSIC_MOODS.includes(opts.mood)) throw new Error(`Unknown mood: ${String(opts.mood)}`);
  if (!(opts.seconds > 0) || opts.seconds > MAX_SECONDS) throw new Error(`A bed is 0 to ${MAX_SECONDS} seconds.`);
  const plan = planScore(opts);
  const L = new Float32Array(plan.total);
  const R = new Float32Array(plan.total);
  const cache = new Map<number, Float32Array>();
  const reverb = new Reverb();
  const wetL = new Float32Array(BLOCK);
  const wetR = new Float32Array(BLOCK);
  const mono = new Float32Array(BLOCK);
  const blocks = Math.ceil(plan.total / BLOCK);
  for (let b = 0; b < blocks; b++) {
    const from = b * BLOCK;
    const to = Math.min(plan.total, from + BLOCK);
    renderRange(plan, L, R, from, to, cache);
    const len = to - from;
    for (let n = 0; n < len; n++) mono[n] = 0.5 * (L[from + n]! + R[from + n]!);
    const wl = len === BLOCK ? wetL : wetL.subarray(0, len);
    const wr = len === BLOCK ? wetR : wetR.subarray(0, len);
    reverb.block(mono.subarray(0, len), wl, wr);
    for (let n = 0; n < len; n++) {
      L[from + n] = L[from + n]! + 0.2 * wl[n]!;
      R[from + n] = R[from + n]! + 0.2 * wr[n]!;
    }
    yield (b + 1) / blocks;
  }
  // Ring-out: the home chord fades over its last seconds, so the film ends without a chop or a loop seam.
  const fadeFrom = Math.max(0, plan.total - Math.round(RING_OUT * SAMPLE_RATE));
  const fade = (n: number) => (n <= fadeFrom ? 1 : 0.5 + 0.5 * Math.cos((Math.PI * (n - fadeFrom)) / (plan.total - fadeFrom)));
  // Level: the RMS is set to the target, and the peak may not pass the ceiling. The loudest sample decides when both cannot hold.
  let sum = 0;
  let peak = 0;
  for (let from = 0; from < plan.total; from += BLOCK) {
    const to = Math.min(plan.total, from + BLOCK);
    for (let n = from; n < to; n++) {
      const g = fade(n);
      const l = L[n]! * g;
      const r = R[n]! * g;
      L[n] = l;
      R[n] = r;
      sum += l * l + r * r;
      peak = Math.max(peak, Math.abs(l), Math.abs(r));
    }
    yield 1;
  }
  const rms = Math.sqrt(sum / (2 * Math.max(1, plan.total)));
  const gain = Math.min(rms > 0 ? TARGET_RMS / rms : 1, peak > 0 ? PEAK_CEILING / peak : 1);
  for (let from = 0; from < plan.total; from += BLOCK) {
    const to = Math.min(plan.total, from + BLOCK);
    for (let n = from; n < to; n++) {
      L[n] = L[n]! * gain;
      R[n] = R[n]! * gain;
    }
    yield 1;
  }
  return [L, R];
}

/** The whole bed at once, for tests and scripts. A server uses composeScoreAsync, which yields between blocks. */
export function composeScore(opts: ScoreOptions): StereoBed {
  const steps = composeSteps(opts);
  for (;;) {
    const next = steps.next();
    if (next.done) return next.value;
  }
}

/** The whole bed, yielding to the event loop between blocks so no other request waits for long. */
export async function composeScoreAsync(opts: ScoreOptions): Promise<StereoBed> {
  const steps = composeSteps(opts);
  for (;;) {
    const next = steps.next();
    if (next.done) return next.value;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

/** A 16-bit stereo WAV at 48 kHz. Samples are clamped to the range, never wrapped. */
export function wavBytes([L, R]: StereoBed, sampleRate = SAMPLE_RATE): Uint8Array {
  const frames = L.length;
  const dataBytes = frames * 4;
  const out = new Uint8Array(44 + dataBytes);
  const view = new DataView(out.buffer);
  const text = (at: number, s: string) => {
    for (let i = 0; i < s.length; i++) out[at + i] = s.charCodeAt(i);
  };
  text(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 2, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 4, true);
  view.setUint16(32, 4, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, dataBytes, true);
  let at = 44;
  for (let n = 0; n < frames; n++) {
    for (const c of [L[n]!, R[n]!]) {
      const v = Math.max(-1, Math.min(1, c));
      view.setInt16(at, Math.round(v < 0 ? v * 32768 : v * 32767), true);
      at += 2;
    }
  }
  return out;
}
