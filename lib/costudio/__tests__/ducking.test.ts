/**
 * The music goes down under the voice with the film's own ducking filter, checked with real ffmpeg. The voice here is a synthetic
 * speech-like tone in bursts (the real Mac voice is checked by hand in the report); the music is a composed bed. It runs only where
 * ffmpeg is installed, and says so when it is not.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, promises as fs, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ffmpegPath } from '../exec';
import { duckingFilter } from '../film';
import { composeScore, wavBytes, SAMPLE_RATE } from '../score';

const haveFfmpeg = (() => {
  try {
    return existsSync(ffmpegPath());
  } catch {
    return false;
  }
})();

let dir = '';
beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'duck-'));
});
afterAll(async () => {
  if (dir) await fs.rm(dir, { recursive: true, force: true });
});

/** The samples of a 16-bit WAV: left and right channels, read from its data chunk. */
function readWav(bytes: Buffer): [Float32Array, Float32Array] {
  let at = 12;
  while (at < bytes.length - 8) {
    const id = bytes.toString('latin1', at, at + 4);
    const size = bytes.readUInt32LE(at + 4);
    if (id === 'data') {
      const frames = Math.floor(Math.min(size, bytes.length - at - 8) / 4);
      const L = new Float32Array(frames);
      const R = new Float32Array(frames);
      for (let i = 0; i < frames; i++) {
        L[i] = bytes.readInt16LE(at + 8 + i * 4) / 32768;
        R[i] = bytes.readInt16LE(at + 8 + i * 4 + 2) / 32768;
      }
      return [L, R];
    }
    at += 8 + size + (size % 2);
  }
  throw new Error('no data chunk');
}

const db = (x: number) => 20 * Math.log10(Math.max(x, 1e-9));
function windowRms(x: Float32Array, from: number, len: number): number {
  let s = 0;
  for (let i = from; i < from + len; i++) s += x[i]! * x[i]!;
  return Math.sqrt(s / len);
}

describe.skipIf(!haveFfmpeg)('ducking with real ffmpeg', () => {
  it('lowers the music by at least 6 dB in every window with speech, and leaves the gaps alone', () => {
    const seconds = 12;
    const bed = path.join(dir, 'bed.wav');
    const voice = path.join(dir, 'voice.wav');
    const ducked = path.join(dir, 'ducked.wav');
    const plain = path.join(dir, 'plain.wav');
    const bedBytes = wavBytes(composeScore({ mood: 'warm', seconds, seed: 1 }));
    writeFileSync(bed, bedBytes);
    // Speech-like bursts: 2.5 seconds of voice, then 1.5 seconds of gap, repeated. A voice of about -22 dBFS.
    const voiceExpr = '(0.11*sin(2*PI*180*t)+0.05*sin(2*PI*540*t)+0.03*sin(2*PI*1210*t))*(0.55+0.45*sin(2*PI*4*t))*lt(mod(t,4),2.5)';
    const ff = ffmpegPath();
    execFileSync(ff, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `aevalsrc='${voiceExpr}':s=48000:d=${seconds}:c=stereo`, '-c:a', 'pcm_s16le', voice]);
    const level = '0.18';
    // The same chain as the film's join: the music at its level, keyed by the voice.
    execFileSync(ff, ['-hide_banner', '-loglevel', 'error', '-y', '-i', bed, '-i', voice, '-filter_complex', `[0:a]volume=${level}[mu];[1:a]asplit=2[va1][va2];[va2]anullsink;[mu][va1]${duckingFilter()}[duck]`, '-map', '[duck]', '-c:a', 'pcm_s16le', ducked]);
    execFileSync(ff, ['-hide_banner', '-loglevel', 'error', '-y', '-i', bed, '-filter:a', `volume=${level}`, '-c:a', 'pcm_s16le', plain]);

    const [vL] = readWav(readFileSync(voice));
    const [dL] = readWav(readFileSync(ducked));
    const [pL] = readWav(readFileSync(plain));
    const win = Math.round(0.1 * SAMPLE_RATE);
    const speechDrops: number[] = [];
    const gapChanges: number[] = [];
    const n = Math.min(vL.length, dL.length, pL.length);
    for (let from = 0; from + win <= n; from += win) {
      const v = db(windowRms(vL, from, win));
      const change = db(windowRms(dL, from, win)) - db(windowRms(pL, from, win));
      if (v > -30) speechDrops.push(change);
      else if (v < -60 && from >= win * 5 && Array.from({ length: 5 }, (_, k) => db(windowRms(vL, from - (k + 1) * win, win)) < -60).every(Boolean)) gapChanges.push(change);
    }
    const worst = Math.max(...speechDrops);
    const average = speechDrops.reduce((a, b) => a + b, 0) / speechDrops.length;
    const gapAverage = gapChanges.reduce((a, b) => a + b, 0) / gapChanges.length;
    // The numbers are printed so a run shows them, not just a pass.
    console.log(`ducking: ${speechDrops.length} speech windows, music ${average.toFixed(1)} dB on average, least ${worst.toFixed(1)} dB; ${gapChanges.length} gap windows, ${gapAverage.toFixed(1)} dB`);
    expect(speechDrops.length).toBeGreaterThan(20);
    expect(worst).toBeLessThanOrEqual(-6);
    expect(Math.abs(gapAverage)).toBeLessThan(0.5);
  });
});
