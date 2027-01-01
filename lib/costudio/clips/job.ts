/**
 * The clip job: makes a moving clip of one shot from its chosen still, through the clip program (clipChild.ts). A shot longer than
 * one clip is made in parts, one after another: each part starts from the last good frame of the one before (partFiles.ts), and
 * each finished part is saved in a small manifest, so a Stop or a restart carries on from the next part. The heavy lock is held for
 * one part at a time, so a waiting picture or clip of another film may go between two parts. If a later part fails, the finished
 * parts are kept and the rest of the shot is a slow move, and the person is told so.
 */
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, promises as fs } from 'node:fs';
import path from 'node:path';
import type { AssetKind } from '../assets';
import type { ChangeOutcome, Who } from '../store';
import type { RunOutcome, Runner } from '../jobs';
import { seedFor } from '../prompt';
import type { Project, Shot, Take } from '../types';
import { runClipChild, type ClipSpawn } from './clipChild';
import { availableMemoryGb, CLIP_WANTS_GB, MEMORY_LOW } from './freeMemory';
import { withHeavyLock } from './heavy';
import { CLIP_FPS, clipRequestFor, framesFor } from './request';
import { CLIP_MODEL } from './plan';
import { MAX_PARTS } from './parts';
import { joinParts, lastFrame } from './partFiles';
import { CLIP_NOT_SET_UP } from './view';
import { freeBytesAt, lowSpaceWordsFor, CLIP_NEEDS_BYTES } from '../freeSpace';

export interface ClipProgram {
  modelDir: string;
  tokenizerDir: string;
  python: string;
  script: string;
  spawn: ClipSpawn;
}

export interface ClipEnv {
  readProject(id: string): Promise<Project | null>;
  readAsset(id: string, hash: string): Promise<{ path: string } | null>;
  changeProject(id: string, req: { rev: number; requestId: string; by: Who; ops: unknown }): Promise<ChangeOutcome>;
  storeAsset(id: string, kind: AssetKind, bytes: Uint8Array): Promise<{ ok: true; hash: string; mime: string } | { ok: false; reason: string }>;
  /** A folder for the clip while it is made. */
  workDirOf(id: string): string;
  /** The clip program on this Mac, or null when it is not set up. */
  program(): Promise<ClipProgram | null>;
  /** Stops the local picture program, so the clip has the memory. */
  stopPictures(): Promise<void>;
  /** The memory available now, in GB, or null when unknown. Read after the picture program has stopped. */
  memoryGb?(): Promise<number | null>;
  /** The free bytes where the clip is made. Read from the disk when absent. */
  freeBytes?(dir: string): Promise<number | null>;
}

/** The words a take keeps: the shot's own picture and action, so a later change of the shot shows the take is older. */
export function takePrompt(shot: Shot): string {
  return `${shot.picture}\n${shot.action}`;
}

const newId = () => randomBytes(6).toString('hex');
const MAX_SEED = 2 ** 31 - 16;

/** What is kept for a shot's clip while it is made: what every part is made from (its fingerprint), and the parts finished. */
interface Manifest {
  fingerprint: string;
  parts: { file: string; framesKept: number }[];
}

/** A fingerprint of everything a part is made from. A part made from other words, length, size, still or seed is never joined to these. */
export function partsFingerprint(input: { words: string; format: string; width: number; height: number; seconds: number[]; frames: number[]; still: string; seed: number; count: number }): string {
  return createHash('sha256').update(JSON.stringify(input)).digest('hex');
}

/** The folder of one shot's parts. It is kept by shot, not by job, so a new Make picks up a stopped one. */
const partsDir = (workDir: string, shot: string) => path.join(workDir, 'clip-parts', shot);
const manifestOf = (dir: string) => path.join(dir, 'manifest.json');

async function readManifest(dir: string): Promise<Manifest | null> {
  try {
    return JSON.parse(await fs.readFile(manifestOf(dir), 'utf8')) as Manifest;
  } catch {
    return null;
  }
}

async function writeManifest(dir: string, m: Manifest): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
  const part = `${manifestOf(dir)}.${randomBytes(4).toString('hex')}.part`;
  await fs.writeFile(part, JSON.stringify(m), { mode: 0o600 });
  await fs.rename(part, manifestOf(dir));
}

export function makeClip(env: ClipEnv): Runner {
  return async (job, ctx): Promise<RunOutcome> => {
    const project = await env.readProject(job.project);
    if (!project) return { ok: false, says: 'The film is gone.' };
    const shot = project.shots.find((s) => s.id === job.shot);
    if (!shot) return { ok: false, says: 'The shot is gone.' };
    const still = shot.takes.find((t) => t.id === shot.still);
    if (!still) return { ok: false, says: `Make the picture for "${shot.name}" first.` };
    const request = clipRequestFor(project, shot, job.format ?? project.formats[0] ?? '16:9');
    if (!request.ok) return { ok: false, says: request.says };
    const picture = await env.readAsset(project.id, still.asset);
    if (!picture) return { ok: false, says: 'The picture for this shot is missing. Make it again.' };
    const program = await env.program();
    if (!program) return { ok: false, says: CLIP_NOT_SET_UP };
    const workDir = env.workDirOf(project.id);
    const low = lowSpaceWordsFor(await (env.freeBytes ?? freeBytesAt)(workDir), CLIP_NEEDS_BYTES);
    if (low) return { ok: false, says: low };

    // One clip, or the shot in equal parts (parts.ts). One clip keeps the request's own length.
    const count = Math.min(MAX_PARTS, Math.max(1, job.parts ?? 1));
    const seconds = Array.from({ length: count }, () => shot.seconds / count);
    const frames = count === 1 ? [request.frames] : seconds.map((sec) => framesFor(sec));
    // The same seed for the same shot, moved on by each take, as a still does.
    const seed = (seedFor(project.id, shot.id) + shot.takes.length) % MAX_SEED;
    const dir = partsDir(workDir, shot.id);

    // A manifest from an earlier run carries on only when it is for the same still, parts and seed.
    // A manifest carries on only when every part is made from the same fingerprint and every part file is still there.
    const fingerprint = partsFingerprint({ words: request.prompt, format: job.format ?? '16:9', width: request.width, height: request.height, seconds, frames, still: still.asset, seed, count });
    const savedManifest = await readManifest(dir);
    const intact = savedManifest !== null && savedManifest.fingerprint === fingerprint && savedManifest.parts.every((p) => existsSync(p.file));
    const manifest: Manifest = savedManifest && intact ? savedManifest : { fingerprint, parts: [] };
    if (!(savedManifest && intact)) {
      await fs.rm(dir, { recursive: true, force: true });
      await writeManifest(dir, manifest);
    }

    let note: string | undefined;
    // Only the making is timed: a clip that waits for another heavy job, or parts kept from an earlier run, must not change the estimate.
    const made = { count: 0, ms: 0 };
    for (let i = manifest.parts.length; i < count; i++) {
      if (ctx.signal.aborted) return { ok: false, says: 'Stopped. The finished parts are kept.' };
      const label = count > 1 ? `Clip ${i + 1} of ${count}. ` : '';
      // Part 0 starts from the chosen still; each later part from the last good frame of the one before. A frame that cannot be
      // read is a later part that failed: the finished parts are used, and the rest is a slow move.
      let pic = picture.path;
      if (i > 0) {
        pic = path.join(dir, `last-${i - 1}.png`);
        try {
          if (!existsSync(pic)) await lastFrame(manifest.parts[i - 1]!.file, pic);
        } catch {
          note = `Made ${i} of ${count} clips. The rest of the shot is a slow move.`;
          break;
        }
      }
      const out = path.join(dir, `part-${i}.mp4`);
      const outcome = await withHeavyLock(async () => {
        if (ctx.signal.aborted) return undefined;
        await env.stopPictures();
        const memory = await (env.memoryGb ?? availableMemoryGb)().catch(() => null);
        const slow = memory !== null && memory < CLIP_WANTS_GB ? ` ${MEMORY_LOW}` : '';
        await ctx.says(`${label}Making the clip.${slow}`, i / count);
        const began = Date.now();
        const ran = await runClipChild(
          { modelDir: program.modelDir, tokenizerDir: program.tokenizerDir, picture: pic, prompt: request.prompt, out, width: request.width, height: request.height, frames: frames[i]!, seed },
          { python: program.python, script: program.script, spawn: program.spawn },
          // Each part reports 0 to 1; across the shot that is (part + progress) / parts, so the bar never goes back.
          { signal: ctx.signal, says: (line, progress) => void ctx.says(`${label}${line}${slow}`, progress === null ? null : (i + progress) / count) },
        );
        if (ran.ok) {
          made.count += 1;
          made.ms += Date.now() - began;
        }
        return ran;
      }, ctx.signal);
      if (!outcome) return { ok: false, says: 'Stopped. The finished parts are kept.' };
      if (!outcome.ok) {
        if (outcome.stopped) return { ok: false, says: 'Stopped. The finished parts are kept.' };
        // The first part must work; a later part that fails leaves the finished parts in use, and the rest a slow move.
        if (i === 0) return { ok: false, says: outcome.says };
        note = `Made ${i} of ${count} clips. The rest of the shot is a slow move.`;
        break;
      }
      manifest.parts.push({ file: outcome.out, framesKept: outcome.framesKept });
      await writeManifest(dir, manifest);
    }

    const files = manifest.parts.map((p) => p.file);
    const framesKept = manifest.parts.reduce((sum, p) => sum + p.framesKept, 0);
    if (files.length === 0) return { ok: false, says: 'The clip was not made. Try again.' };
    const joined = path.join(dir, `clip-${job.id}.mp4`);
    try {
      if (files.length === 1) await fs.copyFile(files[0]!, joined);
      else await joinParts(files, joined);
    } catch (error) {
      return { ok: false, says: error instanceof Error ? error.message : 'The clip could not be joined. Try again.' };
    }
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await fs.readFile(joined));
    } catch {
      return { ok: false, says: 'The clip file was not written. Try again.' };
    }
    const saved = await env.storeAsset(project.id, 'clip', bytes);
    if (!saved.ok) return { ok: false, says: saved.reason };
    const take: Take = {
      id: newId(),
      kind: 'clip',
      asset: saved.hash,
      mime: saved.mime,
      width: request.width,
      height: request.height,
      seconds: framesKept / CLIP_FPS,
      by: CLIP_MODEL.by,
      prompt: takePrompt(shot),
      costCents: 0,
      // The words ask for a steady camera, so the film adds the shot's chosen move once (film.ts).
      camera: 'steady',
      at: Date.now(),
    };
    // A stale revision means someone changed the film while the clip was made: read it again and send once more.
    for (let attempt = 0; attempt < 3; attempt++) {
      const current = await env.readProject(project.id);
      if (!current) return { ok: false, says: 'The film is gone.' };
      const outcome = await env.changeProject(project.id, {
        rev: current.rev,
        requestId: `clip-${job.id}-${attempt}`,
        by: job.by,
        ops: [{ op: 'add_take', shot: shot.id, use: true, take }],
      });
      if (outcome.ok) {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
        return { ok: true, ...(note ? { note } : {}), ...(made.count ? { clipSeconds: made.ms / 1000 / made.count } : {}) };
      }
      if (outcome.why !== 'stale') return { ok: false, says: outcome.error };
    }
    return { ok: false, says: 'The film kept changing, so the clip was not added. Try again.' };
  };
}
