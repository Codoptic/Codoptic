/**
 * The music's duck curve: the gain the sidechain compressor (DUCKING, duckingFilter) puts on the music under the film's voices. The
 * export makes it with the same filter as the mix, and writes it once as raw 32-bit gains at DUCK_RATE, so the player reads the same
 * gains the export applies. The key is the film's voices on the film's clock, at their voice level 1, as joinArgs builds it.
 */
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { ffmpegPath, run } from './exec';
import { DUCK_RATE, duckingFilter } from './mix';
import type { JoinVoice } from './film';
import type { Project } from './types';
import { place, type Plan } from './timeline';
import { cachedSpoken } from './spoken';
import { lineVoiceOf, voiceCacheKey, voiceToSpeak, type SpokenFile } from './voice';

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

/** The ffmpeg arguments that write the duck curve of `voices` over `total` seconds to `out` (raw 32-bit float, mono, DUCK_RATE). */
export function duckCurveArgs(voices: JoinVoice[], total: number, out: string): string[] {
  const inputs: string[] = [];
  const parts: string[] = [];
  const keyIns: string[] = ['[kbase]'];
  parts.push(`aevalsrc=0:d=${total}:s=48000[kbase]`);
  voices.forEach((v, k) => {
    inputs.push('-i', v.file);
    const ms = Math.max(0, Math.round(v.start * 1000));
    parts.push(`[${k}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=mono,adelay=${ms}:all=1[kv${k}]`);
    keyIns.push(`[kv${k}]`);
  });
  parts.push(`${keyIns.join('')}amix=inputs=${keyIns.length}:duration=first:dropout_transition=0:normalize=0[key]`);
  parts.push(`aevalsrc=1:d=${total}:s=48000[music]`);
  parts.push(`[music][key]${duckingFilter()}[duck]`);
  parts.push(`[duck]aresample=${DUCK_RATE}:filter_size=64,aformat=sample_fmts=flt:channel_layouts=mono[curve]`);
  return ['-hide_banner', '-nostats', '-y', ...inputs, '-filter_complex', parts.join(';'), '-map', '[curve]', '-f', 'f32le', '-t', String(total), out];
}

/** The curve's file for a film's voices, made once and kept in workDir/duck, keyed by what it depends on. Empty when there are no voices. */
export async function duckCurveFile(voices: JoinVoice[], total: number, workDir: string): Promise<string | null> {
  if (voices.length === 0) return null;
  const key = createHash('sha256').update(JSON.stringify(['duck-v1', total.toFixed(3), voices.map((v) => [path.basename(v.file), v.start.toFixed(3)])])).digest('hex').slice(0, 24);
  const out = path.join(workDir, 'duck', `${key}.f32`);
  if (await fs.stat(out).then(() => true, () => false)) return out;
  await fs.mkdir(path.dirname(out), { recursive: true });
  const tmp = `${out}.${process.pid}.tmp`;
  const r = await run(ffmpegPath(), duckCurveArgs(voices, total, tmp), { nice: true });
  if (r.code !== 0) {
    await fs.rm(tmp, { force: true });
    throw new Error(`ffmpeg could not make the music's duck curve: ${r.stderr.trim().split('\n').slice(-2).join(' ') || 'no detail'}`);
  }
  await fs.rename(tmp, out);
  return out;
}

/** The voices of a film on its clock: each shot's spoken file and where its line starts (the same lines the export mixes). */
export async function voicesOf(project: Project, plan: Plan, workDir: string): Promise<JoinVoice[]> {
  if (!project.voice.on) return [];
  const out: JoinVoice[] = [];
  for (const p of plan.placed) {
    const shot = project.shots.find((s) => s.id === p.shot);
    if (!shot || p.speech === undefined || !shot.line.trim()) continue;
    const voice = await voiceToSpeak(lineVoiceOf(shot, project.voice.name));
    const key = voiceCacheKey({ text: shot.line.trim(), voice, rate: project.voice.rate });
    const index = await readJson<SpokenFile>(path.join(workDir, 'speech', `${key}.json`));
    if (index?.file) out.push({ file: index.file, start: p.speech });
  }
  return out;
}

/** The film's duck curve file, planned from the lines already made (the same plan the export makes), or null when there is no voice. */
export async function filmDuckCurve(project: Project, workDir: string): Promise<string | null> {
  const plan = place(project, await cachedSpoken(project, { cacheDir: workDir }));
  return duckCurveFile(await voicesOf(project, plan, workDir), plan.total, workDir);
}
