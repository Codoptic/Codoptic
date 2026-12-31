import { describe, expect, it } from 'vitest';
import { MUSIC_MOODS } from '../types';
import { chordsOf, composeScore, composeScoreAsync, composeSteps, SAMPLE_RATE, segmentsOf, tonicOf, voiceChord, wavBytes } from '../score';

const peakOf = (xs: Float32Array) => xs.reduce((m, x) => Math.max(m, Math.abs(x)), 0);

describe('composeScore', () => {
  it('makes exactly the length asked, to the sample, in stereo', () => {
    for (const seconds of [1, 7.3, 30]) {
      const [L, R] = composeScore({ mood: 'warm', seconds, seed: 1 });
      expect(L.length).toBe(Math.round(seconds * SAMPLE_RATE));
      expect(R.length).toBe(L.length);
    }
  });

  it('gives the same samples for the same mood, length, seed and cuts', () => {
    const a = composeScore({ mood: 'bright', seconds: 12, seed: 42, cuts: [0, 4, 8] });
    const b = composeScore({ mood: 'bright', seconds: 12, seed: 42, cuts: [0, 4, 8] });
    expect(Buffer.from(a[0]!.buffer).equals(Buffer.from(b[0]!.buffer))).toBe(true);
    expect(Buffer.from(a[1]!.buffer).equals(Buffer.from(b[1]!.buffer))).toBe(true);
  });

  it('gives different music for two seeds', () => {
    const [a] = composeScore({ mood: 'calm', seconds: 12, seed: 1 });
    const [b] = composeScore({ mood: 'calm', seconds: 12, seed: 2 });
    let diff = 0;
    for (let i = 0; i < a!.length; i++) diff = Math.max(diff, Math.abs(a![i]! - b![i]!));
    expect(diff).toBeGreaterThan(0.01);
  });

  it('never goes over the peak ceiling, for every mood', () => {
    for (const mood of MUSIC_MOODS) {
      const [L, R] = composeScore({ mood, seconds: 20, seed: 9, cuts: [0, 5, 10, 15] });
      expect(Math.max(peakOf(L), peakOf(R))).toBeLessThanOrEqual(0.841);
    }
  });

  it('is near silence over the last 0.2 seconds, and ends on a ring-out rather than a cut', () => {
    for (const mood of MUSIC_MOODS) {
      const [L, R] = composeScore({ mood, seconds: 10, seed: 3 });
      const tail = Math.round(0.2 * SAMPLE_RATE);
      expect(peakOf(L.subarray(L.length - tail))).toBeLessThan(0.01);
      expect(peakOf(R.subarray(R.length - tail))).toBeLessThan(0.01);
      // The ring-out is a fade, not a stop: the sound before it is still there.
      expect(peakOf(L.subarray(L.length - Math.round(2.5 * SAMPLE_RATE), L.length - Math.round(2 * SAMPLE_RATE)))).toBeGreaterThan(0.01);
    }
  });

  it('has no jump between neighbouring samples large enough to click', () => {
    for (const mood of MUSIC_MOODS) {
      const [L, R] = composeScore({ mood, seconds: 15, seed: 5 });
      for (const ch of [L, R]) {
        let worst = 0;
        for (let i = 1; i < ch.length; i++) worst = Math.max(worst, Math.abs(ch[i]! - ch[i - 1]!));
        expect(worst).toBeLessThan(0.1);
      }
    }
  });

  it('has energy in every four-second window', () => {
    for (const mood of MUSIC_MOODS) {
      const [L] = composeScore({ mood, seconds: 30, seed: 11, cuts: [0, 8, 16, 24] });
      const win = 4 * SAMPLE_RATE;
      for (let from = 0; from + win <= L.length; from += win) {
        let s = 0;
        for (let i = from; i < from + win; i++) s += L[i]! * L[i]!;
        expect(Math.sqrt(s / win)).toBeGreaterThan(0.02);
      }
    }
  });

  it('is near the loudness target, about -16 LUFS', () => {
    const [L, R] = composeScore({ mood: 'warm', seconds: 20, seed: 4 });
    let s = 0;
    for (let i = 0; i < L.length; i++) s += L[i]! * L[i]! + R[i]! * R[i]!;
    const rms = Math.sqrt(s / (2 * L.length));
    // About -16 LUFS: an RMS near -19 dBFS (0.108) for these beds.
    expect(rms).toBeGreaterThan(0.09);
    expect(rms).toBeLessThan(0.13);
  });

  it('composes 60 seconds in under 3 seconds', () => {
    // The best of three: one go on a shared machine also times whatever else is running (3.07 s on GitHub, 31 Dec 2026). Code that
    // really became slow is slow every time.
    let best = Infinity;
    for (let go = 0; go < 3 && best >= 3000; go++) {
      const t0 = Date.now();
      composeScore({ mood: 'driving', seconds: 60, seed: 8, cuts: [0, 10, 20, 30, 40, 50] });
      best = Math.min(best, Date.now() - t0);
    }
    expect(best).toBeLessThan(3000);
  });

  it('yields between blocks, so no block holds the thread for long', () => {
    const steps = composeSteps({ mood: 'bright', seconds: 30, seed: 2 });
    let last = performance.now();
    let worst = 0;
    let n = 0;
    for (;;) {
      const r = steps.next();
      const now = performance.now();
      worst = Math.max(worst, now - last);
      last = now;
      n++;
      if (r.done) break;
    }
    expect(n).toBeGreaterThan(20);
    // A block is half a second of sound; a single block should take a small fraction of the 50 ms budget on a normal Mac.
    expect(worst).toBeLessThan(150);
  });

  it('gives the same samples through the async path', async () => {
    const sync = composeScore({ mood: 'tender', seconds: 6, seed: 12 });
    const async = await composeScoreAsync({ mood: 'tender', seconds: 6, seed: 12 });
    expect(Buffer.from(sync[0]!.buffer).equals(Buffer.from(async[0]!.buffer))).toBe(true);
  });

  it('refuses an unknown mood and a length out of range', () => {
    expect(() => composeScore({ mood: 'happy' as never, seconds: 5, seed: 1 })).toThrow();
    expect(() => composeScore({ mood: 'warm', seconds: 0, seed: 1 })).toThrow();
    expect(() => composeScore({ mood: 'warm', seconds: 601, seed: 1 })).toThrow();
  });
});

describe('the music itself', () => {
  it('moves each voice of a chord by a fifth at most, through every mood', () => {
    for (const mood of MUSIC_MOODS) {
      let prev = [53, 57, 60];
      for (const chord of chordsOf(mood)) {
        const next = voiceChord(prev, chord);
        for (let i = 0; i < 3; i++) expect(Math.abs(next[i]! - prev[i]!)).toBeLessThanOrEqual(7);
        prev = next;
      }
    }
  });

  it('puts a chord change on a sixteenth-note point near a shot start when that costs under 0.3 s', () => {
    // The bar line is at 3 s; a shot starts 0.12 s after it, so the chord change moves onto that shot.
    const plain = segmentsOf('warm', 12, []);
    const bar = plain[1]!.start;
    const cut = bar + 0.12;
    const segs = segmentsOf('warm', 12, [0, cut]);
    const boundary = segs[1]!.start;
    expect(boundary).not.toBe(bar);
    expect(Math.abs(boundary - cut)).toBeLessThan(0.1);
    expect(Math.abs(boundary - bar)).toBeLessThan(0.3);
  });

  it('keeps the chord changes where they are when the nearest shot is further than 0.3 s away', () => {
    const plain = segmentsOf('warm', 12, []);
    const far = segmentsOf('warm', 12, [0, plain[1]!.start + 0.9]);
    expect(far[1]!.start).toBeCloseTo(plain[1]!.start, 6);
  });

  it('ends on the home chord, exactly at the length asked', () => {
    for (const mood of MUSIC_MOODS) {
      const segs = segmentsOf(mood, 17.25, [0, 5, 9]);
      expect(segs[segs.length - 1]!.end).toBe(17.25);
      const home = tonicOf(mood);
      expect(segs[segs.length - 1]!.chord.root).toBe(home);
    }
  });
});

describe('wavBytes', () => {
  it('writes a 16-bit stereo 48 kHz WAV of the right size', () => {
    const [L, R] = composeScore({ mood: 'calm', seconds: 2, seed: 1 });
    const bytes = wavBytes([L, R]);
    const v = new DataView(bytes.buffer);
    const text = (at: number, n: number) => Buffer.from(bytes.subarray(at, at + n)).toString('latin1');
    expect(text(0, 4)).toBe('RIFF');
    expect(text(8, 4)).toBe('WAVE');
    expect(v.getUint16(22, true)).toBe(2);
    expect(v.getUint32(24, true)).toBe(SAMPLE_RATE);
    expect(v.getUint16(34, true)).toBe(16);
    expect(v.getUint32(40, true)).toBe(L!.length * 4);
    expect(bytes.byteLength).toBe(44 + L!.length * 4);
  });
});

