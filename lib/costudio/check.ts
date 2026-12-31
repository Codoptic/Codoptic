/**
 * Checks a finished film against its plan: its length, size, frame rate and codecs, its loudness and true peak, black or frozen
 * parts that were not planned, and a shot with a spoken line but no sound. It writes a poster picture from the middle of the
 * longest shot. Findings are in plain words for the person.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { ffmpegPath, ffprobePath, run } from './exec';
import { parseSilences, type Silence } from './voice';
import type { Plan } from './timeline';
import type { Format } from './types';
import { FORMAT_SIZE } from './types';

export interface Finding { level: 'ok' | 'warn' | 'fail'; text: string }
export interface Span { start: number; end: number }

export interface Measured {
  seconds: number;
  planSeconds: number;
  width: number;
  height: number;
  expectWidth: number;
  expectHeight: number;
  fps: number;
  pix: string;
  vcodec: string;
  acodec: string;
  lufs: number;
  truePeak: number;
  black: Span[];
  freeze: Span[];
  silence: Span[];
  /** Still pictures are planned to stand still at their ends (a camera move eases in and out), so a freeze there is expected. */
  plannedHolds: Span[];
  /** Times where a fade through black is planned. */
  plannedFades: Span[];
  /** A shot with a spoken line: how much of its speech is silent in the film. */
  voiced: { shot: string; start: number; end: number; silentFraction: number }[];
}

export function parseProbe(json: string): { seconds: number; width: number; height: number; fps: number; pix: string; vcodec: string; acodec: string } {
  const j = JSON.parse(json) as { format?: { duration?: string }; streams?: { codec_type?: string; codec_name?: string; width?: number; height?: number; r_frame_rate?: string; pix_fmt?: string }[] };
  const v = j.streams?.find((s) => s.codec_type === 'video');
  const a = j.streams?.find((s) => s.codec_type === 'audio');
  const [num, den] = (v?.r_frame_rate ?? '0/1').split('/').map(Number);
  return {
    seconds: Number(j.format?.duration ?? 0),
    width: v?.width ?? 0,
    height: v?.height ?? 0,
    fps: num && den ? Math.round((num / den) * 1000) / 1000 : 0,
    pix: v?.pix_fmt ?? '',
    vcodec: v?.codec_name ?? '',
    acodec: a?.codec_name ?? '',
  };
}

/** Reads the integrated loudness and the true peak from ebur128's summary. */
export function parseEbur(log: string): { lufs: number; truePeak: number } {
  // Only the summary counts: the lines before it are running readings taken while the film was still gating in.
  const summary = log.slice(Math.max(0, log.lastIndexOf('Summary:')));
  const lufs = /I:\s+(-?[\d.]+) LUFS/.exec(summary);
  const after = summary.slice(summary.indexOf('True peak'));
  const peak = /Peak:\s+(-?[\d.]+) dBFS/.exec(after);
  return { lufs: lufs ? Number(lufs[1]) : NaN, truePeak: peak ? Number(peak[1]) : NaN };
}

export function parseBlack(log: string): Span[] {
  const out: Span[] = [];
  for (const m of log.matchAll(/black_start:([\d.]+) black_end:([\d.]+)/g)) out.push({ start: Number(m[1]), end: Number(m[2]) });
  return out;
}

export function parseFreeze(log: string): Span[] {
  const out: Span[] = [];
  let start: number | null = null;
  for (const line of log.split('\n')) {
    const s = /freeze_start: ([\d.]+)/.exec(line);
    if (s) start = Number(s[1]);
    const e = /freeze_end: ([\d.]+)/.exec(line);
    if (e && start !== null) {
      out.push({ start, end: Number(e[1]) });
      start = null;
    }
  }
  return out;
}

function inside(span: Span, holds: Span[], pad = 0.25): boolean {
  return holds.some((h) => span.start >= h.start - pad && span.end <= h.end + pad);
}

/** Turns the measurements into findings in plain words. Pure. */
export function judge(m: Measured): Finding[] {
  const out: Finding[] = [];
  const dLen = Math.abs(m.seconds - m.planSeconds);
  out.push(dLen <= 0.1
    ? { level: 'ok', text: `Length ${m.seconds.toFixed(2)} s, within 0.1 s of the plan (${m.planSeconds.toFixed(2)} s).` }
    : { level: 'fail', text: `Length ${m.seconds.toFixed(2)} s is ${dLen.toFixed(2)} s away from the plan of ${m.planSeconds.toFixed(2)} s.` });
  const sizeOk = m.width === m.expectWidth && m.height === m.expectHeight;
  out.push(sizeOk
    ? { level: 'ok', text: `Size ${m.width}×${m.height}, as planned.` }
    : { level: 'fail', text: `Size is ${m.width}×${m.height}; it should be ${m.expectWidth}×${m.expectHeight}.` });
  out.push(m.fps === 30 && m.pix === 'yuv420p' && m.vcodec === 'h264' && m.acodec === 'aac'
    ? { level: 'ok', text: 'Frame rate 30, H.264 video in yuv420p, AAC sound.' }
    : { level: 'fail', text: `Frame rate ${m.fps}, video ${m.vcodec} ${m.pix}, sound ${m.acodec}. It should be 30 fps, H.264 yuv420p, AAC.` });
  // A film with no voice and no music is silent on purpose.
  const silent = m.voiced.length === 0 && !Number.isFinite(m.truePeak);
  if (silent) {
    out.push({ level: 'ok', text: 'No sound: the film has no voice and no music.' });
  } else if (!Number.isFinite(m.truePeak) || m.truePeak > -1) {
    out.push({ level: 'fail', text: `True peak is ${m.truePeak} dB. It must be under -1 dB.` });
  } else {
    out.push({ level: 'ok', text: `True peak ${m.truePeak} dB, under -1 dB.` });
  }
  if (silent) {
    // Nothing to measure.
  } else if (!Number.isFinite(m.lufs) || Math.abs(m.lufs + 14) > 1) {
    out.push({ level: 'warn', text: `Loudness is ${m.lufs} LUFS; the target is -14. It may sound quieter or louder than planned.` });
  } else {
    out.push({ level: 'ok', text: `Loudness ${m.lufs} LUFS, close to -14.` });
  }
  for (const b of m.black) {
    if (inside(b, m.plannedFades, 0.6)) continue;
    out.push({ level: 'warn', text: `The picture goes black from ${b.start.toFixed(1)} s to ${b.end.toFixed(1)} s, and nothing planned it.` });
  }
  for (const f of m.freeze) {
    if (inside(f, m.plannedHolds)) continue;
    out.push({ level: 'warn', text: `The picture stands still from ${f.start.toFixed(1)} s to ${f.end.toFixed(1)} s, and no still picture is planned there.` });
  }
  for (const v of m.voiced) {
    if (v.silentFraction >= 0.8) {
      out.push({ level: 'fail', text: `${v.shot} has a spoken line, but it is silent from ${v.start.toFixed(1)} s to ${v.end.toFixed(1)} s.` });
    }
  }
  return out;
}

/** The time of the middle of the longest shot: the poster's moment. */
export function posterTime(plan: Plan): number {
  const longest = plan.placed.reduce<{ start: number; seconds: number } | null>((best, p) => (!best || p.seconds > best.seconds ? p : best), null);
  return longest ? longest.start + longest.seconds / 2 : 0;
}

export async function checkFilm(input: { file: string; plan: Plan; format: Format; draft: boolean; stills: boolean[]; workDir: string; voiced: { shot: string; start: number; end: number }[] }): Promise<{ findings: Finding[]; measured: Measured; poster: string }> {
  const ff = ffmpegPath();
  const probe = await run(ffprobePath(), ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', input.file]);
  const p = parseProbe(probe.stdout);
  const size = FORMAT_SIZE[input.format];
  const expectW = input.draft ? Math.round(size.width / 4) * 2 : size.width;
  const expectH = input.draft ? Math.round(size.height / 4) * 2 : size.height;
  const loud = await run(ff, ['-hide_banner', '-nostats', '-i', input.file, '-af', 'ebur128=peak=true', '-f', 'null', '-']);
  const e = parseEbur(loud.stderr);
  const vis = await run(ff, ['-hide_banner', '-nostats', '-i', input.file, '-vf', 'blackdetect=d=0.5:pix_th=0.10,freezedetect=n=0.003:d=1.0', '-an', '-f', 'null', '-']);
  const sil = await run(ff, ['-hide_banner', '-nostats', '-i', input.file, '-vn', '-af', 'silencedetect=noise=-45dB:d=0.8', '-f', 'null', '-']);
  const silences: Silence[] = parseSilences(sil.stderr);
  const silenceSpans: Span[] = silences.map((s) => ({ start: s.start, end: s.end ?? p.seconds }));
  const voiced = input.voiced.map((v) => {
    const covered = silenceSpans.reduce((sum, s) => sum + Math.max(0, Math.min(s.end, v.end) - Math.max(s.start, v.start)), 0);
    const span = Math.max(0.001, v.end - v.start);
    return { shot: v.shot, start: v.start, end: v.end, silentFraction: Math.min(1, covered / span) };
  });
  const plannedHolds = input.plan.placed.filter((_, i) => input.stills[i]).map((x) => ({ start: x.start, end: x.start + x.seconds }));
  const plannedFades = input.plan.placed.filter((x) => x.overlap > 0).map((x) => ({ start: x.start, end: x.start + x.overlap }));
  const measured: Measured = {
    seconds: p.seconds, planSeconds: input.plan.total, width: p.width, height: p.height, expectWidth: expectW, expectHeight: expectH,
    fps: p.fps, pix: p.pix, vcodec: p.vcodec, acodec: p.acodec, lufs: e.lufs, truePeak: e.truePeak,
    black: parseBlack(vis.stderr), freeze: parseFreeze(vis.stderr), silence: silenceSpans, plannedHolds, plannedFades, voiced,
  };
  const findings = judge(measured);
  await fs.mkdir(path.join(input.workDir, 'posters'), { recursive: true });
  const poster = path.join(input.workDir, 'posters', `${path.basename(input.file, '.mp4')}.jpg`);
  await run(ff, ['-hide_banner', '-nostats', '-y', '-ss', String(posterTime(input.plan)), '-i', input.file, '-frames:v', '1', '-q:v', '3', poster]);
  return { findings, measured, poster };
}
