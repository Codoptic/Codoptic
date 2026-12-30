/**
 * Makes a picture for place_picture through the shared picture service (lib/media). A free or local route runs now; a paid
 * route is planned and then waits for the person's approval, so this never starts a paid call by itself. The made picture is
 * stored in the design as an asset, and its id is returned to the agent.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { planImage, startIfFree } from '@/lib/media/service';
import { approveJob, runJob, type RunnerDeps } from '@/lib/media/runner';
import type { Availability } from '@/lib/media/catalog';
import type { JobOwner } from '@/lib/media/store';
import { designsRoot, storeAsset } from '../store';

export interface PictureDeps extends RunnerDeps {
  availability: Availability;
  monthlyPaidCapUsd?: number;
}

/** A picture made, the reason none was, or a paid picture offered: its job waits until the person says yes. */
export type PictureResult = { assetId: string } | { error: string } | { offer: { jobId: string; price: string; model: string } };

/** A prompt makes a picture. A confirm (the job id from an earlier offer) makes the paid picture after the person's yes. */
export type PictureMaker = (prompt: string, confirm?: string) => Promise<PictureResult>;

interface Pending { jobId: string; quotedUsd: number | null; model: string }

const pendingFile = (designId: string): string => path.join(designsRoot(), designId, 'pending-pictures.json');

async function readPending(designId: string): Promise<Pending[]> {
  try {
    return JSON.parse(await readFile(pendingFile(designId), 'utf8')) as Pending[];
  } catch {
    return [];
  }
}

async function writePending(designId: string, list: Pending[]): Promise<void> {
  await mkdir(path.dirname(pendingFile(designId)), { recursive: true });
  await writeFile(pendingFile(designId), JSON.stringify(list.slice(-20)));
}

const money = (usd: number | null): string => (usd === null ? 'a price that is not confirmed' : `about $${usd.toFixed(2)}`);

export function pictureMaker(designId: string, owner: JobOwner, deps: PictureDeps): PictureMaker {
  return async (prompt, confirm) => {
    if (confirm) {
      // Only a job this design offered earlier can be paid for, and only once.
      const pending = await readPending(designId);
      const offer = pending.find((p) => p.jobId === confirm);
      if (!offer) return { error: 'There is no picture waiting for a yes in this design. Ask the person again before you make a paid picture.' };
      await writePending(designId, pending.filter((p) => p.jobId !== confirm));
      await approveJob(deps, confirm, offer.quotedUsd);
      const job = await runJob(deps, confirm);
      if (job.status !== 'done') return { error: job.error ?? `The picture did not finish (${job.status}).` };
      return storeJobPicture(designId, deps, job, prompt);
    }
    if (!prompt.trim()) return { error: 'Say what picture to make.' };
    const planned = await planImage({ prompt, format: 'png', count: 1 }, owner, deps);
    if (!planned.ok) return { error: planned.error };
    if (planned.planned.route.needsApproval) {
      const quotedUsd = planned.planned.route.estimate.totalUsd;
      const model = planned.planned.route.model.label;
      await writePending(designId, [...(await readPending(designId)), { jobId: planned.planned.job.id, quotedUsd, model }]);
      return { offer: { jobId: planned.planned.job.id, price: money(quotedUsd), model } };
    }
    const job = await startIfFree(planned.planned, deps);
    if (job.status !== 'done') return { error: job.error ?? `The picture did not finish (${job.status}).` };
    return storeJobPicture(designId, deps, job, prompt);
  };
}

async function storeJobPicture(designId: string, deps: PictureDeps, job: { id: string; outputs: Array<{ file: string; format: string }> }, prompt: string): Promise<PictureResult> {
  const out = job.outputs[0];
  if (!out) return { error: 'The picture job finished without a picture.' };
  // The runner records the picture's path; resolve keeps an absolute path as it is and joins a plain name onto the job folder.
  const bytes = await readFile(path.resolve(deps.store.dir(job.id), out.file));
  const mime = out.format === 'jpg' ? 'image/jpeg' : `image/${out.format}`;
  const stored = await storeAsset(designId, { bytes, ext: out.format as 'png' | 'jpg' | 'webp', mime, name: prompt.slice(0, 60) });
  if (!stored) return { error: 'The design could not keep the picture.' };
  return { assetId: stored.assetId };
}

