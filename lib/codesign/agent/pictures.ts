/**
 * Makes a picture for place_picture through the shared picture service (lib/media). A free or local route runs now; a paid
 * route is planned and then waits for the person's approval, so this never starts a paid call by itself. The made picture is
 * stored in the design as an asset, and its id is returned to the agent.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { planImage, startIfFree } from '@/lib/media/service';
import type { RunnerDeps } from '@/lib/media/runner';
import type { Availability } from '@/lib/media/catalog';
import type { JobOwner } from '@/lib/media/store';
import { storeAsset } from '../store';

export interface PictureDeps extends RunnerDeps {
  availability: Availability;
  monthlyPaidCapUsd?: number;
}

/** What place_picture gets: a function from a prompt to an asset id, or to the reason no picture was made. */
export type PictureMaker = (prompt: string) => Promise<{ assetId: string } | { error: string }>;

export function pictureMaker(designId: string, owner: JobOwner, deps: PictureDeps): PictureMaker {
  return async (prompt) => {
    const planned = await planImage({ prompt, format: 'png', count: 1 }, owner, deps);
    if (!planned.ok) return { error: planned.error };
    if (planned.planned.route.needsApproval) {
      return { error: 'The only picture model available is paid, so the picture waits for the person to approve it. It is not made yet.' };
    }
    const job = await startIfFree(planned.planned, deps);
    if (job.status !== 'done') return { error: job.error ?? `The picture did not finish (${job.status}).` };
    const out = job.outputs[0];
    if (!out) return { error: 'The picture job finished without a picture.' };
    // The runner records the picture's path; resolve keeps an absolute path as it is and joins a plain name onto the job folder.
    const bytes = await readFile(path.resolve(deps.store.dir(job.id), out.file));
    const mime = out.format === 'jpg' ? 'image/jpeg' : `image/${out.format}`;
    const stored = await storeAsset(designId, { bytes, ext: out.format, mime, name: prompt.slice(0, 60) });
    if (!stored) return { error: 'The design could not keep the picture.' };
    return { assetId: stored.assetId };
  };
}

