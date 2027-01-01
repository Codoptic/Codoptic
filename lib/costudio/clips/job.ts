/**
 * The clip job: makes a moving clip of one shot from its chosen still, through the clip program (clipChild.ts), one at a time with
 * any local picture (heavy.ts). The finished clip is stored and added as a take that is in use, so the still stays one click away.
 * A stop ends the child at once. A failure keeps the film as it was. Its words are the shot's own words in the take (see takePrompt).
 */
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { AssetKind } from '../assets';
import type { ChangeOutcome, Who } from '../store';
import type { RunOutcome, Runner } from '../jobs';
import { seedFor } from '../prompt';
import type { Project, Shot, Take } from '../types';
import { runClipChild, type ClipSpawn } from './clipChild';
import { availableMemoryGb, CLIP_WANTS_GB, MEMORY_LOW } from './freeMemory';
import { withHeavyLock } from './heavy';
import { CLIP_FPS, clipRequestFor } from './request';
import { CLIP_NEEDS_BYTES, freeBytesAt, lowSpaceWordsFor } from '../freeSpace';
import { CLIP_MODEL } from './plan';
import { CLIP_NOT_SET_UP } from './view';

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
    const low = lowSpaceWordsFor(await (env.freeBytes ?? freeBytesAt)(env.workDirOf(project.id)), CLIP_NEEDS_BYTES);
    if (low) return { ok: false, says: low };

    const made = await withHeavyLock(async (): Promise<RunOutcome> => {
      if (ctx.signal.aborted) return { ok: false, says: 'Stopped.' };
      await env.stopPictures();
      const memory = await (env.memoryGb ?? availableMemoryGb)().catch(() => null);
      const slow = memory !== null && memory < CLIP_WANTS_GB ? ` ${MEMORY_LOW}` : '';
      await ctx.says(`Making the clip.${slow}`, 0.02);
      const out = path.join(env.workDirOf(project.id), `clip-${job.id}.mp4`);
      await fs.mkdir(path.dirname(out), { recursive: true });
      // The same seed for the same shot, moved on by each take, as a still does.
      const seed = (seedFor(project.id, shot.id) + shot.takes.length) % MAX_SEED;
      const run = await runClipChild(
        { modelDir: program.modelDir, tokenizerDir: program.tokenizerDir, picture: picture.path, prompt: request.prompt, out, width: request.width, height: request.height, frames: request.frames, seed },
        { python: program.python, script: program.script, spawn: program.spawn },
        { signal: ctx.signal, says: (line, progress) => void ctx.says(`${line}${slow}`, progress) },
      );
      if (!run.ok) return run.stopped ? { ok: false, says: 'Stopped.' } : { ok: false, says: run.says };
      let bytes: Uint8Array;
      try {
        bytes = new Uint8Array(await fs.readFile(run.out));
      } catch {
        return { ok: false, says: 'The clip file was not written. Try again.' };
      }
      await fs.rm(run.out, { force: true }).catch(() => undefined);
      const saved = await env.storeAsset(project.id, 'clip', bytes);
      if (!saved.ok) return { ok: false, says: saved.reason };
      const take: Take = {
        id: newId(),
        kind: 'clip',
        asset: saved.hash,
        mime: saved.mime,
        width: request.width,
        height: request.height,
        seconds: run.framesKept / CLIP_FPS,
        by: CLIP_MODEL.by,
        prompt: takePrompt(shot),
        costCents: 0,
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
        if (outcome.ok) return { ok: true };
        if (outcome.why !== 'stale') return { ok: false, says: outcome.error };
      }
      return { ok: false, says: 'The film kept changing, so the clip was not added. Try again.' };
    }, ctx.signal);
    return made ?? { ok: false, says: 'Stopped.' };
  };
}
