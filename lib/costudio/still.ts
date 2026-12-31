/**
 * Makes one still of a shot through lib/media: the words come from prompt.ts, planImage checks them and picks a route, and
 * startIfFree runs it only when the route is free or local. A paid-only route is refused here, so nothing paid can start from
 * Costudio in this version. Stopping the still cancels the picture job.
 */
import { promises as fs } from 'node:fs';
import { cancelJob, type RunnerDeps } from '@/lib/media/runner';
import { planImage, startIfFree, type ImageInput } from '@/lib/media/service';
import type { Availability } from '@/lib/media/catalog';
import type { JobEnv, StillResult } from './jobs';
import { pictureRequest } from './prompt';

export const PAID_ONLY_LINE = 'Only a paid picture model is set up. Costudio makes stills with a free or local model in this version: set one up in Settings.';

/** The local picture program takes seeds below this. */
const MAX_SEED = 2 ** 31 - 16;

export interface StillEnv extends RunnerDeps {
  availability: Availability;
  monthlyPaidCapUsd?: number;
}

/** The still maker the job queue uses. Its words come from prompt.ts; its route comes from lib/media. */
export function makeStill(env: StillEnv): JobEnv['still'] {
  return async (signal: AbortSignal, ctx): Promise<StillResult> => {
    const request = pictureRequest(ctx.project, ctx.shot, ctx.format);
    // One film keeps one seed, so its pictures look alike; each new take of a shot moves on from it, so it is a new picture.
    const input: ImageInput = { prompt: request.prompt, count: 1, format: 'png', aspect: ctx.format, seed: (request.seed + ctx.shot.takes.length) % MAX_SEED };
    const planned = await planImage(input, 'code', env);
    if (!planned.ok) return { ok: false, says: planned.error };
    const jobId = planned.planned.job.id;
    if (planned.planned.route.tier === 'paid') {
      await cancelJob(env, jobId).catch(() => undefined);
      return { ok: false, says: PAID_ONLY_LINE };
    }
    const onAbort = () => void cancelJob(env, jobId).catch(() => undefined);
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      const job = await startIfFree(planned.planned, env);
      const out = job.outputs[0];
      if (job.status !== 'done' || !out) return { ok: false, says: job.error ?? 'The picture did not come back. Try again.' };
      // The output file is already an absolute path inside the picture job's own folder.
      const bytes = new Uint8Array(await fs.readFile(out.file));
      return { ok: true, bytes, by: `${job.provider}:${job.model}` };
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  };
}
