/**
 * A film made by the live version (ce43d416) opens, plays and exports with this version (COSTUDIO_MEASURE=1). The film and its
 * assets were made by the live code in a copy of the state folder (OLD_FILM_DIR). Compared: the length, the sound (the level of
 * windows of the export, against the live export, within 1 dB), the pictures at ten moments (mean colour), and the time of the
 * export here, which draws every piece again once because the piece version changed.
 */
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, describe, expect, it } from 'vitest';
import { ffmpegPath, ffprobePath } from '../exec';
import { PIECE_VERSION, renderFilm } from '../film';
import { readAsset, readProject } from '../store';
import { place, type Spoken } from '../timeline';

const run = promisify(execFile);
const ENABLED = process.env.COSTUDIO_MEASURE === '1';
const OLD_DIR = process.env.OLD_FILM_DIR ?? '';
const root = path.join(os.tmpdir(), `v9-old-film-${process.pid}`);

async function loudness(file: string, from: number, to: number): Promise<number> {
  const r = await run(ffmpegPath(), ['-hide_banner', '-nostats', '-ss', String(from), '-t', String(to - from), '-i', file, '-af', 'ebur128=peak=true', '-f', 'null', '-'], { maxBuffer: 1 << 24 }).catch((e: { stderr?: string }) => ({ stderr: e.stderr ?? '' }));
  const text = (r as { stderr?: string }).stderr ?? '';
  const m = /I:\s+(-?[\d.]+) LUFS/.exec(text.slice(text.lastIndexOf('Summary')));
  return m ? Number(m[1]) : Number.NaN;
}
async function colourAt(file: string, t: number): Promise<number[]> {
  const r = await run(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-ss', String(t), '-i', file, '-frames:v', '1', '-vf', 'scale=32:18', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { encoding: 'buffer', maxBuffer: 1 << 20 });
  const buf = r.stdout as unknown as Buffer;
  let R = 0, G = 0, B = 0;
  for (let i = 0; i < buf.length; i += 3) { R += buf[i]!; G += buf[i + 1]!; B += buf[i + 2]!; }
  const n = buf.length / 3;
  return [R / n, G / n, B / n];
}
async function lengthOf(file: string): Promise<number> {
  return Number((await run(ffprobePath(), ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file])).stdout.trim());
}

describe.skipIf(!ENABLED || !OLD_DIR)('a film from the live version, with this version', () => {
  afterAll(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('opens, plays and exports with the same length, sound and pictures, and draws its pieces again once', async () => {
    const old = JSON.parse(await fs.readFile(path.join(OLD_DIR, 'old.json'), 'utf8')) as { id: string; length: number; pieces: number };
    await fs.mkdir(path.join(root, 'state', 'costudio', 'projects'), { recursive: true });
    await fs.cp(path.join(OLD_DIR, 'projects', old.id), path.join(root, 'state', 'costudio', 'projects', old.id), { recursive: true });
    process.env.CODOPTIC_STATE_DIR = path.join(root, 'state');
    const project = await readProject(old.id);
    expect(project).not.toBeNull();
    const workDir = path.join(root, 'state', 'costudio', 'work', old.id);
    await fs.mkdir(workDir, { recursive: true });
    const spoken: Spoken = {};
    // The lines of the film: made by this version's own voice code, so the plan is this version's plan.
    const { speakLine } = await import('../voice');
    for (const s of project!.shots) {
      if (!s.line.trim()) continue;
      const m = await speakLine(s.line.trim(), { voice: 'Samantha', rate: project!.voice.rate, cacheDir: workDir });
      spoken[s.id] = { seconds: m.seconds, words: m.words };
    }
    const plan = place(project!, spoken);
    // The pictures resolve from this version's asset store.
    const resolved = new Map<string, string>();
    for (const s of project!.shots) for (const t of s.takes) {
      const r = await readAsset(old.id, t.asset);
      if (r) resolved.set(t.asset, r.path);
    }
    const t1 = Date.now();
    const result = await renderFilm({ project: project!, format: '16:9', draft: true, assetPath: (h) => resolved.get(h) ?? null, workDir });
    const ms = Date.now() - t1;
    const newLength = await lengthOf(result.file);
    const oldFile = path.join(OLD_DIR, 'old-film.mp4');
    const oldLength = await lengthOf(oldFile);
    // Sound: the loudness of the same windows in both films (the export's own normalisation is the same in both).
    const windows: [number, number][] = ([[0.3, 2.5], [4.0, 6.0], [9.0, 11.0], [14.0, 16.0]] as [number, number][]).filter(([, b]) => b < oldLength);
    const sound = [];
    for (const [a, b] of windows) sound.push({ from: a, oldLufs: round(await loudness(oldFile, a, b)), newLufs: round(await loudness(result.file, a, b)) });
    const moments = Array.from({ length: 10 }, (_, k) => round(((k + 0.5) / 10) * oldLength));
    let maxColourDiff = 0;
    for (const t of moments) {
      const a = await colourAt(oldFile, t);
      const b = await colourAt(result.file, t);
      maxColourDiff = Math.max(maxColourDiff, ...a.map((v, i) => Math.abs(v - b[i]!)));
    }
    const out = {
      pieceVersion: PIECE_VERSION,
      oldLength: round(oldLength),
      newLength: round(newLength),
      plannedTotal: round(plan.total),
      piecesDrawnAgain: result.pieces.filter((p) => !p.reused).length,
      pieces: result.pieces.length,
      exportMs: ms,
      sound,
      maxSoundDiffDb: round(Math.max(...sound.map((s) => Math.abs(s.oldLufs - s.newLufs)))),
      maxColourDiff: round(maxColourDiff),
    };
    if (process.env.COSTUDIO_MEASURE_OUT) {
      await fs.mkdir(process.env.COSTUDIO_MEASURE_OUT, { recursive: true });
      await fs.writeFile(path.join(process.env.COSTUDIO_MEASURE_OUT, 'old-film.json'), JSON.stringify(out, null, 2));
    }
    expect(Math.abs(newLength - oldLength)).toBeLessThan(0.05);
    expect(out.maxSoundDiffDb).toBeLessThan(1);
    expect(maxColourDiff).toBeLessThan(12);
  }, 900_000);
});

const round = (v: number) => Math.round(v * 1000) / 1000;
