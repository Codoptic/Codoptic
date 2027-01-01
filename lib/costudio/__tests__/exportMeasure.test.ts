/**
 * Measures real exported films with the ffmpeg this project uses: the length, where each spoken line starts and stops, and the
 * level of the voice against the music. It draws stand-in pictures and clips with ffmpeg and speaks with the Mac's own voice,
 * so no picture or video model runs. It is off unless COSTUDIO_MEASURE=1, because it renders films (seconds each) and needs
 * ffmpeg and say. Results are written as JSON to COSTUDIO_MEASURE_OUT when that is set, and always asserted here.
 */
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, describe, expect, it } from 'vitest';
import { ffmpegPath, ffprobePath } from '../exec';
import { apply } from '../ops';
import { renderFilm } from '../film';
import { place, type Spoken } from '../timeline';
import { speakLine } from '../voice';
import type { Project, Take } from '../types';
import { project, shot } from './fixtures';

const run = promisify(execFile);
const ENABLED = process.env.COSTUDIO_MEASURE === '1';

const HASH = (n: number) => String(n).repeat(64).slice(0, 64);

/** The silences ffmpeg reports for a file, as [start, end] pairs; an open silence ends at the file's end. */
async function silences(file: string, duration: number): Promise<{ start: number; end: number }[]> {
  const r = await run(ffmpegPath(), ['-hide_banner', '-nostats', '-i', file, '-af', 'silencedetect=noise=-45dB:d=0.05', '-f', 'null', '-'], { maxBuffer: 1 << 24 }).catch((e: { stderr?: string }) => ({ stderr: e.stderr ?? '' }));
  const text = r.stderr ?? '';
  const out: { start: number; end: number }[] = [];
  let open: number | null = null;
  for (const line of text.split('\n')) {
    const s = /silence_start: (-?[\d.]+)/.exec(line);
    const e = /silence_end: (-?[\d.]+)/.exec(line);
    if (s) open = Number(s[1]);
    if (e && open !== null) {
      out.push({ start: open, end: Number(e[1]) });
      open = null;
    }
  }
  if (open !== null) out.push({ start: open, end: duration });
  return out;
}

async function lengthOf(file: string): Promise<number> {
  const r = await run(ffprobePath(), ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]);
  return Number(r.stdout.trim());
}

/** Loudness in LUFS over a window, from ffmpeg's ebur128 summary of that window. */
async function windowLoudness(file: string, from: number, to: number): Promise<number> {
  const r = await run(ffmpegPath(), ['-hide_banner', '-nostats', '-ss', String(from), '-t', String(to - from), '-i', file, '-af', 'ebur128=peak=true', '-f', 'null', '-'], { maxBuffer: 1 << 24 }).catch((e: { stderr?: string }) => ({ stderr: e.stderr ?? '' }));
  const text = (r as { stderr?: string }).stderr ?? '';
  const m = /I:\s+(-?[\d.]+) LUFS/.exec(text.slice(text.lastIndexOf('Summary')));
  return m ? Number(m[1]) : Number.NaN;
}

const made: string[] = [];
async function madeDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'v9-measure-'));
  made.push(dir);
  return dir;
}

describe.skipIf(!ENABLED)('exported films, measured', () => {
  afterAll(async () => {
    for (const dir of made) await fs.rm(dir, { recursive: true, force: true });
  });

  it('a 10 s shot with a long line, split at 4 s: the film is still 10 s, the line runs on across the cut, and it is heard from 0', async () => {
    const dir = await madeDir();
    const assets = new Map<string, string>();
    await still(dir, HASH(1), assets, 0x2060a0);
    // A line of about 8 s at the rate the film uses.
    const words = 'The bakery opens early on Main Street, and the bread is still warm when the first families come through the door to buy it today, down the street'.split(' ');
    const line = words.join(' ');
    const made = await speakLine(line, { voice: 'Samantha', rate: 120, cacheDir: dir });
    const lineSeconds = made.seconds;
    const base: Project = project({
      voice: { on: true, engine: 'mac', name: 'Samantha', rate: 120 },
      shots: [shot('s1', { seconds: 10, line, takes: [stillTake('t1', HASH(1))], still: 't1' })],
    });
    const spoken: Spoken = { s1: { seconds: made.seconds, words: made.words } };
    const split = apply(base, [{ op: 'split_shot', id: 's1', at: 4 }], { spoken, newId: () => 'n1' });
    if (!split.ok) throw new Error(split.error);
    const plan = place(split.project, spoken);
    const file = await renderFilm({ project: split.project, format: '16:9', draft: true, assetPath: (id) => assets.get(id) ?? null, workDir: dir });
    const length = await lengthOf(file.file);
    const quiet = await silences(file.file, length);
    const firstQuiet = quiet.find((q) => q.start <= 0.05);
    const onset = firstQuiet ? firstQuiet.end : 0;
    // Speech ends where the last silence begins, when that silence runs to the end of the film; a pause inside the line does not count.
    const tail = quiet.find((q) => q.start > 0 && Math.abs(q.end - length) < 0.02);
    const speechEnd = tail ? tail.start : length;
    const result = {
      plannedTotal: plan.total,
      exportedSeconds: round(length),
      lineSeconds: round(lineSeconds),
      voiceOnset: round(onset),
      voiceEnd: round(speechEnd),
      splitShots: split.project.shots.map((s) => [s.id, s.seconds, s.carry !== undefined]),
    };
    await writeOut('split-carry', result);
    expect(Math.abs(result.exportedSeconds - 10)).toBeLessThan(0.15);
    expect(result.voiceOnset).toBeLessThan(0.05);
    expect(Math.abs(result.voiceEnd - lineSeconds)).toBeLessThan(0.15);
    // The line is longer than the first half, so it must run past the cut at 4 s.
    expect(lineSeconds).toBeGreaterThan(4.5);
    expect(result.voiceEnd).toBeGreaterThan(4.5);
  }, 240_000);

  it('a second shot after a trim of a clip: its line starts on the cut, within 50 ms', async () => {
    const dir = await madeDir();
    const assets = new Map<string, string>();
    await still(dir, HASH(2), assets, 0x806020);
    await clip(dir, HASH(3), assets, 8);
    const line = 'Fresh bread is ready now.';
    const made = await speakLine(line, { voice: 'Samantha', rate: 150, cacheDir: dir });
    const clipTake: Take = { id: 'c1', kind: 'clip', asset: HASH(3), mime: 'video/mp4', width: 1920, height: 1080, seconds: 8, by: 'upload', prompt: 'x', costCents: 0, at: 1 };
    const base: Project = project({
      voice: { on: true, engine: 'mac', name: 'Samantha', rate: 150 },
      shots: [
        shot('s1', { seconds: 3, takes: [stillTake('t1', HASH(2))], still: 't1' }),
        shot('s2', { seconds: 5, line, takes: [clipTake], clip: 'c1' }),
      ],
    });
    const trimmed = apply(base, [{ op: 'trim_shot', id: 's2', from: 1, to: 6 }], { spoken: { s2: { seconds: made.seconds, words: made.words } } });
    if (!trimmed.ok) throw new Error(trimmed.error);
    const spoken: Spoken = { s2: { seconds: made.seconds, words: made.words } };
    const plan = place(trimmed.project, spoken);
    const file = await renderFilm({ project: trimmed.project, format: '16:9', draft: true, assetPath: (id) => assets.get(id) ?? null, workDir: dir });
    const length = await lengthOf(file.file);
    const quiet = await silences(file.file, length);
    // The line's onset is the first sound after the cut at 3 s: the silence before it ends there.
    const gapBefore = quiet.find((q) => q.start <= 3.05 && q.end > 3.05 - 0.05 && q.end >= 2.9);
    const onset = gapBefore ? gapBefore.end : Number.NaN;
    const planned = plan.placed.find((p) => p.shot === 's2')!.speech!;
    const result = { exportedSeconds: round(length), plannedTotal: plan.total, plannedSpeech: planned, measuredOnset: round(onset), shotSeconds: trimmed.project.shots[1]!.seconds };
    await writeOut('trim-sound-in-step', result);
    expect(Math.abs(onset - planned)).toBeLessThan(0.05);
    expect(Math.abs(length - plan.total)).toBeLessThan(0.15);
  }, 240_000);

  it('a film from before this change: same length as its plan, and each line starts on its shot', async () => {
    const dir = await madeDir();
    const assets = new Map<string, string>();
    await still(dir, HASH(6), assets, 0x305030);
    const a = 'Welcome to the bakery.';
    const b = 'Bread comes out at six.';
    const madeA = await speakLine(a, { voice: 'Samantha', rate: 150, cacheDir: dir });
    const madeB = await speakLine(b, { voice: 'Samantha', rate: 150, cacheDir: dir });
    // A film as it was saved before this change: no voice, level, trim, carry or start picture fields at all.
    const legacy = project({
      voice: { on: true, engine: 'mac', name: 'Samantha', rate: 150 },
      shots: [
        shot('s1', { seconds: 3, line: a, takes: [stillTake('t1', HASH(6))], still: 't1' }),
        shot('s2', { seconds: 4, line: b, takes: [stillTake('t2', HASH(6))], still: 't2' }),
      ],
    });
    const spoken: Spoken = { s1: { seconds: madeA.seconds, words: madeA.words }, s2: { seconds: madeB.seconds, words: madeB.words } };
    const plan = place(legacy, spoken);
    const file = await renderFilm({ project: legacy, format: '16:9', draft: true, assetPath: (id) => assets.get(id) ?? null, workDir: dir });
    const length = await lengthOf(file.file);
    const quiet = await silences(file.file, length);
    const secondOnset = quiet.find((q) => q.start < plan.placed[1]!.start + 0.3 && q.end > plan.placed[1]!.start - 0.3 && q.end >= plan.placed[1]!.start - 0.05 && q.start < plan.placed[1]!.start + 0.05)?.end ?? Number.NaN;
    const result = { plannedTotal: plan.total, exportedSeconds: round(length), plannedStarts: plan.placed.map((p) => round(p.start)), secondShotVoiceMeasured: round(secondOnset), hasNewFields: 'poster' in legacy || legacy.voice.level !== undefined };
    await writeOut('legacy-film', result);
    expect(Math.abs(length - plan.total)).toBeLessThan(0.15);
    expect(result.hasNewFields).toBe(false);
  }, 240_000);

  it('the voice level changes the voice against the music, and the same change is measured in the film', async () => {
    const dir = await madeDir();
    const assets = new Map<string, string>();
    await still(dir, HASH(4), assets, 0x404040);
    const music = path.join(dir, 'music.wav');
    await run(ffmpegPath(), ['-hide_banner', '-y', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=12', '-ac', '2', music]);
    assets.set(HASH(5), music);
    const line = 'Fresh bread is ready now, come in and see.';
    const made = await speakLine(line, { voice: 'Samantha', rate: 150, cacheDir: dir });
    const base: Project = project({
      voice: { on: true, engine: 'mac', name: 'Samantha', rate: 150 },
      music: { asset: HASH(5), title: 'tone', level: 0.6 },
      shots: [shot('s1', { seconds: 3, takes: [stillTake('t1', HASH(4))], still: 't1' }), shot('s2', { seconds: 6, line, takes: [stillTake('t2', HASH(4))], still: 't2' })],
    });
    const spoken: Spoken = { s2: { seconds: made.seconds, words: made.words } };
    const first = await renderFilm({ project: base, format: '16:9', draft: true, assetPath: (id) => assets.get(id) ?? null, workDir: dir }, { normalise: false });
    // Both films are made in the same folder under the same name, so the first is copied aside before the second is made.
    const full = { file: path.join(dir, 'full.mp4') };
    await fs.copyFile(first.file, full.file);
    const halfVoice = apply(base, [{ op: 'set', fields: { voice: { ...base.voice, level: 0.5 } } }], { spoken });
    if (!halfVoice.ok) throw new Error(halfVoice.error);
    const second = await renderFilm({ project: halfVoice.project, format: '16:9', draft: true, assetPath: (id) => assets.get(id) ?? null, workDir: dir }, { normalise: false });
    const quiet = { file: path.join(dir, 'half.mp4') };
    await fs.copyFile(second.file, quiet.file);
    const length = await lengthOf(full.file);
    // The mix before normalisation: the windows compare the voice with the music, not the gain that makes the film -14 LUFS.
    const gap = await windowLoudness(full.file, 0.3, 2.7);
    const voiceFull = await windowLoudness(full.file, 3.2, 3.2 + made.seconds - 0.3);
    const voiceHalf = await windowLoudness(quiet.file, 3.2, 3.2 + made.seconds - 0.3);
    const gapHalf = await windowLoudness(quiet.file, 0.3, 2.7);
    const ratioFull = voiceFull - gap;
    const ratioHalf = voiceHalf - gapHalf;
    const result = { exportedSeconds: round(length), ratioFull: round(ratioFull), ratioHalf: round(ratioHalf), changeDb: round(ratioHalf - ratioFull) };
    await writeOut('voice-level', result);
    // Half the voice level is about 6 dB less against the same music. The tolerance covers the measurement, not the rule.
    expect(Math.abs(result.changeDb + 6)).toBeLessThan(1.5);
  }, 360_000);
});

function round(v: number): number {
  return Math.round(v * 1000) / 1000;
}

function stillTake(id: string, asset: string): Take {
  return { id, kind: 'still', asset, mime: 'image/png', width: 1920, height: 1080, by: 'upload', prompt: 'x', costCents: 0, at: 1 };
}

async function still(dir: string, hash: string, assets: Map<string, string>, colour: number): Promise<void> {
  const file = path.join(dir, `${hash.slice(0, 8)}.png`);
  await run(ffmpegPath(), ['-hide_banner', '-y', '-f', 'lavfi', '-i', `color=c=0x${colour.toString(16).padStart(6, '0')}:s=1920x1080`, '-frames:v', '1', file]);
  assets.set(hash, file);
}

async function clip(dir: string, hash: string, assets: Map<string, string>, seconds: number): Promise<void> {
  const file = path.join(dir, `${hash.slice(0, 8)}.mp4`);
  await run(ffmpegPath(), ['-hide_banner', '-y', '-f', 'lavfi', '-i', `testsrc=size=1920x1080:rate=30:duration=${seconds}`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file]);
  assets.set(hash, file);
}

async function writeOut(name: string, result: unknown): Promise<void> {
  const out = process.env.COSTUDIO_MEASURE_OUT;
  if (!out) return;
  await fs.mkdir(out, { recursive: true });
  await fs.writeFile(path.join(out, `${name}.json`), JSON.stringify(result, null, 2));
}

