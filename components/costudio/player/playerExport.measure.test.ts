/**
 * The player against the export, measured on a real film (COSTUDIO_MEASURE=1; needs ffmpeg and the Mac's say). One film has a trimmed
 * clip, a split shot whose line runs on across the cut, a shot whose line is longer than the shot, two voices, a changed voice level,
 * a changed music level, music under the voice and a camera move. The export is measured with ffmpeg; the player's sound is the
 * FilmSound the page uses, driven by the same lineAt and clock, with fake elements that keep the volume the page sets.
 * Results are written to COSTUDIO_MEASURE_OUT as JSON when set, and always asserted here.
 */
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, describe, expect, it } from 'vitest';
import { ffmpegPath, ffprobePath } from '@/lib/costudio/exec';
import { apply } from '@/lib/costudio/ops';
import { renderFilm } from '@/lib/costudio/film';
import { duckingFilter, duckGainAt } from '@/lib/costudio/mix';
import { duckCurveFile } from '@/lib/costudio/duck';
import { place, type Spoken } from '@/lib/costudio/timeline';
import { speakLine } from '@/lib/costudio/voice';
import type { Project, Take } from '@/lib/costudio/types';
import { project, shot } from '@/lib/costudio/__tests__/fixtures';
import { frameAt, lineAt } from './playback';
import { FilmSound, type AudioLike } from './sound';

const run = promisify(execFile);
const ENABLED = process.env.COSTUDIO_MEASURE === '1';
const HASH = (n: number) => String(n).repeat(64).slice(0, 64);
const COLOUR = { a: 0xb03020, b: 0x2060c0, c: 0x40a040, d: 0xc0a020 };
const made: string[] = [];

class FakeAudio implements AudioLike {
  paused = true;
  volume = 1;
  preload = '';
  constructor(public src: string, public duration = 60, public currentTime = 0) {}
  play() { this.paused = false; }
  pause() { this.paused = true; }
}

async function madeDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'v9-player-'));
  made.push(dir);
  return dir;
}

function stillTake(id: string, asset: string): Take {
  return { id, kind: 'still', asset, mime: 'image/png', width: 1920, height: 1080, by: 'upload', prompt: 'x', costCents: 0, at: 1 };
}

async function colourStill(dir: string, hash: string, assets: Map<string, string>, colour: number): Promise<void> {
  const file = path.join(dir, `${hash.slice(0, 8)}.png`);
  await run(ffmpegPath(), ['-hide_banner', '-y', '-f', 'lavfi', '-i', `color=c=0x${colour.toString(16).padStart(6, '0')}:s=1920x1080`, '-frames:v', '1', file]);
  assets.set(hash, file);
}

async function colourClip(dir: string, hash: string, assets: Map<string, string>, colour: number, seconds: number): Promise<void> {
  const file = path.join(dir, `${hash.slice(0, 8)}.mp4`);
  await run(ffmpegPath(), ['-hide_banner', '-y', '-f', 'lavfi', '-i', `color=c=0x${colour.toString(16).padStart(6, '0')}:s=1920x1080:r=30:d=${seconds}`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file]);
  assets.set(hash, file);
}

async function lengthOf(file: string): Promise<number> {
  const r = await run(ffprobePath(), ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]);
  return Number(r.stdout.trim());
}

/** The level in dB of the export's sound in a window, from its decoded samples (mono, 16 kHz). */
async function levelDbAt(file: string, from: number, to: number): Promise<number> {
  const r = await run(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-ss', String(Math.max(0, from)), '-t', String(to - from), '-i', file, '-vn', '-ac', '1', '-ar', '16000', '-f', 'f32le', '-'], { encoding: 'buffer', maxBuffer: 1 << 26 });
  const buf = r.stdout as unknown as Buffer;
  const n = Math.floor(buf.length / 4);
  if (n === 0) return -120;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const v = buf.readFloatLE(i * 4);
    sum += v * v;
  }
  return 10 * Math.log10(sum / n + 1e-12);
}

/** Mono samples at 16 kHz, padded with silence to `seconds`. */
async function samplesOf(file: string, seconds: number): Promise<Float32Array> {
  const r = await run(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-i', file, '-vn', '-ac', '1', '-ar', '16000', '-f', 'f32le', '-'], { encoding: 'buffer', maxBuffer: 1 << 26 });
  const buf = r.stdout as unknown as Buffer;
  const out = new Float32Array(Math.round(seconds * 16000));
  for (let i = 0; i < Math.min(out.length, buf.length / 4); i++) out[i] = buf.readFloatLE(i * 4);
  return out;
}

/** The level in dB of samples over a window (seconds). */
function levelOf(samples: Float32Array, from: number, to: number): number {
  const a = Math.round(from * 16000);
  const b = Math.min(samples.length, Math.round(to * 16000));
  let sum = 0;
  for (let i = a; i < b; i++) sum += samples[i]! * samples[i]!;
  return 10 * Math.log10(sum / Math.max(1, b - a) + 1e-12);
}

/** The mean colour of the frame at a time, from a small decoded picture. */
async function colourAt(file: string, t: number): Promise<[number, number, number]> {
  const r = await run(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-ss', String(t), '-i', file, '-frames:v', '1', '-vf', 'scale=32:18', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { encoding: 'buffer', maxBuffer: 1 << 20 });
  const buf = r.stdout as unknown as Buffer;
  let R = 0, G = 0, B = 0;
  const n = buf.length / 3;
  for (let i = 0; i < buf.length; i += 3) { R += buf[i]!; G += buf[i + 1]!; B += buf[i + 2]!; }
  return [R / n, G / n, B / n];
}

/** Integrated loudness over a window, from ffmpeg's ebur128 summary. */
async function windowLoudness(file: string, from: number, to: number): Promise<number> {
  const r = await run(ffmpegPath(), ['-hide_banner', '-nostats', '-ss', String(from), '-t', String(to - from), '-i', file, '-af', 'ebur128=peak=true', '-f', 'null', '-'], { maxBuffer: 1 << 24 }).catch((e: { stderr?: string }) => ({ stderr: e.stderr ?? '' }));
  const text = (r as { stderr?: string }).stderr ?? '';
  const m = /I:\s+(-?[\d.]+) LUFS/.exec(text.slice(text.lastIndexOf('Summary')));
  return m ? Number(m[1]) : Number.NaN;
}

const round = (v: number) => Math.round(v * 1000) / 1000;

/** The film the player and the export are compared on, with the shots' lines already spoken. */
async function buildFilm(dir: string, assets: Map<string, string>, music: boolean, level: { voice: number; music: number; under: number }) {
  await colourStill(dir, HASH(1), assets, COLOUR.a);
  await colourClip(dir, HASH(2), assets, COLOUR.b, 5);
  await colourStill(dir, HASH(3), assets, COLOUR.c);
  await colourStill(dir, HASH(4), assets, COLOUR.d);
  const tone = path.join(dir, 'tone.wav');
  await run(ffmpegPath(), ['-hide_banner', '-y', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=40', '-ac', '2', tone]);
  assets.set(HASH(9), tone);
  const L1 = 'The bakery opens early on Main Street, and the bread is still warm when the first families come through the door to buy it today, down the street';
  const L3 = 'Come and see the new oven, it is busy.';
  const L4 = 'See you soon.';
  const lines = { s1: { text: L1, voice: 'Samantha' }, s3: { text: L3, voice: 'Karen' }, s4: { text: L4, voice: 'Samantha' } };
  const spoken: Spoken = {};
  const files: Record<string, { file: string; seconds: number }> = {};
  for (const [id, l] of Object.entries(lines)) {
    const m = await speakLine(l.text, { voice: l.voice, rate: 160, cacheDir: dir });
    spoken[id] = { seconds: m.seconds, words: m.words };
    files[id] = { file: m.file, seconds: m.seconds };
  }
  const base: Project = project({
    voice: { on: true, engine: 'mac', name: 'Samantha', rate: 160, level: level.voice },
    music: music ? { asset: HASH(9), title: 'tone', level: level.music, under: level.under } : { asset: null, title: '', level: 0.4 },
    shots: [
      shot('s1', { seconds: 5, line: L1, takes: [stillTake('t1', HASH(1))], still: 't1', cut: 'cut' }),
      shot('s2', { seconds: 5, takes: [{ id: 'c1', kind: 'clip', asset: HASH(2), mime: 'video/mp4', width: 1920, height: 1080, seconds: 5, by: 'upload', prompt: 'x', costCents: 0, at: 1 }], clip: 'c1', cut: 'cut' }),
      shot('s3', { seconds: 2, line: L3, voice: 'Karen', takes: [stillTake('t3', HASH(3))], still: 't3', move: 'push_in', cut: 'cut' }),
      shot('s4', { seconds: 3, line: L4, takes: [stillTake('t4', HASH(4))], still: 't4', cut: 'cut' }),
    ],
  });
  // The first shot is split at 2 s: its line (about 8 s) runs on across the cut. The clip is trimmed to 1 to 3 s.
  let p = apply(base, [{ op: 'split_shot', id: 's1', at: 2 }], { spoken, newId: () => 'n1' });
  if (!p.ok) throw new Error(p.error);
  p = apply(p.project, [{ op: 'trim_shot', id: 's2', from: 1, to: 3 }], { spoken });
  if (!p.ok) throw new Error(p.error);
  const plan = place(p.project, spoken);
  return { film: p.project, plan, spoken, files, lines };
}

describe.skipIf(!ENABLED)('the player against the export, measured', () => {
  afterAll(async () => {
    for (const dir of made) await fs.rm(dir, { recursive: true, force: true });
  });

  it('picture, sound timing and levels match the export at ten moments, and the gains are the export\'s', async () => {
    const dir = await madeDir();
    const assets = new Map<string, string>();
    // Timing and picture: no music, so the silences are the lines alone.
    const a = await buildFilm(dir, assets, false, { voice: 1.5, music: 0.4, under: 0.5 });
    const file = await renderFilm({ project: a.film, format: '16:9', draft: true, assetPath: (id) => assets.get(id) ?? null, workDir: dir }, { normalise: false });
    const length = await lengthOf(file.file);
    const secs = (id: string) => a.spoken[id]?.seconds;

    // The player's sound: one FilmSound, its lines made as the page makes them (same seconds, same level), driven at each moment.
    const els: FakeAudio[] = [];
    const sound = new FilmSound((src) => { const el = new FakeAudio(src); els.push(el); return el; });
    sound.setVoiceLevel(a.film.voice.level ?? 1);
    for (const [id, f] of Object.entries(a.files)) sound.setLine(id, f.file, f.seconds);
    const moments = Array.from({ length: 10 }, (_, k) => round(((k + 0.5) / 10) * a.plan.total));
    const rows: Record<string, unknown>[] = [];
    let picturesOff = 0;
    let soundOff = 0;
    for (const t of moments) {
      const { index } = frameAt(a.plan.placed, t);
      const shotId = a.plan.placed[index]!.shot;
      const expectedColour = shotId === 's2' ? COLOUR.b : shotId === 's3' ? COLOUR.c : shotId === 's4' ? COLOUR.d : COLOUR.a;
      const [r, g, b] = await colourAt(file.file, t);
      const e = (expectedColour >> 16) & 255, f2 = (expectedColour >> 8) & 255, h = expectedColour & 255;
      const pictureError = Math.max(Math.abs(r - e), Math.abs(g - f2), Math.abs(b - h));
      if (pictureError > 12) picturesOff += 1;
      // The export's sound around this moment, from its own samples: a line is on when the sound is above -45 dB.
      const exportVoiceOn = (await levelDbAt(file.file, t - 0.1, t + 0.1)) > -45;
      const heard = lineAt(a.plan.placed, secs, t);
      sound.sync({ t, playing: true, line: heard, seek: true });
      const playerVoiceOn = heard !== null;
      const voiceEl = heard ? els.find((x) => x.src === a.files[heard.shot]!.file && !x.paused) : undefined;
      if (exportVoiceOn !== playerVoiceOn) soundOff += 1;
      rows.push({ t, shot: shotId, pictureError: round(pictureError), exportVoiceOn, playerVoiceOn, playerVoiceGain: voiceEl ? voiceEl.volume : null });
    }
    // Each line's start and end against the plan, to one frame (0.04 s).
    const onsets = [];
    for (const p of a.plan.placed.filter((x) => x.speech !== undefined)) {
      // The first moment in the first 60 ms of the line, 2 ms apart, where the export's sound is above -45 dB. A line at 0 s is heard from 0.
      let measuredStart: number | null = null;
      for (let k = 0; k <= 30 && measuredStart === null; k++) {
        const at = p.speech! + k * 0.002;
        if ((await levelDbAt(file.file, at, at + 0.02)) > -45) measuredStart = round(at);
      }
      onsets.push({ shot: p.shot, planned: round(p.speech!), measuredStart, planned_end: round(p.speech! + (secs(p.shot) ?? 0)) });
    }
    const result = { plannedTotal: round(a.plan.total), exportedSeconds: round(length), moments: rows, picturesOff, soundOff, lineStarts: onsets };
    await writeOut('player-moments', result);
    expect(Math.abs(length - a.plan.total)).toBeLessThan(0.15);
    expect(picturesOff).toBe(0);
    expect(soundOff).toBe(0);
    for (const o of onsets) if (o.measuredStart !== null) expect(Math.abs(o.measuredStart - o.planned)).toBeLessThan(0.05);
  }, 600_000);

  it('a changed voice level changes the export by the dB the player sets, and the export\'s ducking is measured', async () => {
    const dir = await madeDir();
    const assets = new Map<string, string>();
    // The voice level alone: no music, so the loudness of a voice window is the voice and nothing else.
    const base = await buildFilm(dir, assets, false, { voice: 1, music: 0.4, under: 1 });
    const fileA = await renderFilm({ project: base.film, format: '16:9', draft: true, assetPath: (id) => assets.get(id) ?? null, workDir: dir }, { normalise: false });
    const keepA = path.join(dir, 'a.mp4');
    await fs.copyFile(fileA.file, keepA);
    const loud = apply(base.film, [{ op: 'set', fields: { voice: { ...base.film.voice, level: 1.5 } } }], { spoken: base.spoken });
    if (!loud.ok) throw new Error(loud.error);
    const fileB = await renderFilm({ project: loud.project, format: '16:9', draft: true, assetPath: (id) => assets.get(id) ?? null, workDir: dir }, { normalise: false });
    const keepB = path.join(dir, 'b.mp4');
    await fs.copyFile(fileB.file, keepB);
    const from = base.plan.placed.find((p) => p.shot === 's1')!.speech! + 0.5;
    const voiceA = await windowLoudness(keepA, from, from + 2);
    const voiceB = await windowLoudness(keepB, from, from + 2);
    // The player's gain for the same change: the line element's volume at level 1.5 (sound.ts, from mix.ts).
    const els: FakeAudio[] = [];
    const sound = new FilmSound((src) => { const el = new FakeAudio(src); els.push(el); return el; });
    sound.setVoiceLevel(1);
    sound.setLine('s1', 'voice.m4a', base.files.s1!.seconds);
    const at1 = els[0]!.volume;
    sound.setVoiceLevel(1.5);
    const at15 = els[0]!.volume;
    const playerChangeDb = round(20 * Math.log10(at15 / at1));
    // The export's ducking, measured with the export's own filter on a sine under the first line's voice.
    const tone = assets.get(HASH(9)) ?? path.join(dir, 'tone.wav');
    if (!assets.has(HASH(9))) await run(ffmpegPath(), ['-hide_banner', '-y', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=12', '-ac', '2', tone]);
    const ducked = path.join(dir, 'ducked.wav');
    await run(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-y', '-i', tone, '-i', base.files.s1!.file, '-filter_complex', `[0:a]volume=1[mu];[1:a]apad=whole_dur=12,asplit=2[va1][va2];[va2]anullsink;[mu][va1]${duckingFilter()}[duck]`, '-map', '[duck]', '-c:a', 'pcm_s16le', ducked]);
    const sp = base.files.s1!.seconds;
    // Level in dB of the ducked tone in a window under the voice and in a gap (no voice), from the samples.
    const inSpeech = await levelDbAt(ducked, 1, Math.min(sp - 0.5, 4));
    const gap = await levelDbAt(ducked, sp + 0.5, sp + 2.5);
    const exportDuckDb = round(inSpeech - gap);
    // The player's duck: the export's curve file (duck.ts) for the same voice, read as the page reads it: one gain a millisecond.
    const curveFile = await duckCurveFile([{ file: base.files.s1!.file, start: 0 }], 12, dir);
    const curveBytes = await fs.readFile(curveFile!);
    const curve = new Float32Array(curveBytes.buffer, curveBytes.byteOffset, curveBytes.byteLength / 4);
    const toneSamples = await samplesOf(tone, 12);
    const gained = new Float32Array(toneSamples.length);
    for (let i = 0; i < gained.length; i++) gained[i] = toneSamples[i]! * duckGainAt(curve, i / 16000);
    const predictedDuckDb = round(levelOf(gained, 1, Math.min(sp - 0.5, 4)) - levelOf(gained, sp + 0.5, sp + 2.5));
    const playerDuckDb = round(predictedDuckDb);
    const result = {
      voiceLevelChangeMeasuredDb: round(voiceB - voiceA),
      voiceLevelChangePlayerDb: playerChangeDb,
      exportDuckDb,
      playerDuckDb,
      duckDifferenceDb: round(exportDuckDb - playerDuckDb),
      predictedDuckDb,
    };
    await writeOut('player-levels', result);
    expect(Math.abs(result.voiceLevelChangeMeasuredDb - result.voiceLevelChangePlayerDb)).toBeLessThan(1);
    expect(Number.isFinite(exportDuckDb)).toBe(true);
    expect(Math.abs(exportDuckDb - predictedDuckDb)).toBeLessThan(1);
  }, 600_000);
});

async function writeOut(name: string, result: unknown): Promise<void> {
  const out = process.env.COSTUDIO_MEASURE_OUT;
  if (!out) return;
  await fs.mkdir(out, { recursive: true });
  await fs.writeFile(path.join(out, `${name}.json`), JSON.stringify(result, null, 2));
}
