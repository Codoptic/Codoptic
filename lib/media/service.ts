/**
 * The one entry point for picture jobs, used by Code Space and Tic. It checks the request, screens the words, picks a route
 * (local, then free, then paid), and creates the job. Free and local jobs then run; paid jobs wait for the person's approval.
 */
import { chooseRoute, type Availability, type Route } from './catalog';
import { checkCap, paidSpentThisMonth } from './cap';
import { screenPrompt } from './safety';
import { MAX_REFERENCES, MAX_REFERENCE_BYTES, sniffImage } from './sniff';
import { createJob, runJob, spaceRefusalFor, type RunnerDeps } from './runner';
import type { JobOwner, JobRecord } from './store';
import type { ImageOp, OutputFormat } from './types';

export interface ImageInput {
  prompt: string;
  op?: ImageOp;
  count?: number;
  size?: string;
  aspect?: string;
  seed?: number;
  references?: Uint8Array[];
  mask?: Uint8Array;
  format?: OutputFormat;
  model?: string;
}

export interface PlannedJob {
  job: JobRecord;
  route: Route;
}

export type PlanResult = { ok: true; planned: PlannedJob } | { ok: false; error: string };

const FORMATS: OutputFormat[] = ['png', 'jpg', 'webp'];

/** The words for a mask. No model route reads a mask yet, so a mask is refused here rather than accepted and ignored. Null when none. */
export function maskRefusalFor(input: Pick<ImageInput, 'mask'>): string | null {
  if (!input.mask) return null;
  return 'Changing one part of a picture with a mask is not available yet. Describe the change in words, or make the picture again.';
}

/** Checks the request and creates the job. Nothing is sent to a provider here. */
export async function planImage(input: ImageInput, owner: JobOwner, deps: RunnerDeps & { availability: Availability; monthlyPaidCapUsd?: number }): Promise<PlanResult> {
  const prompt = (input.prompt ?? '').trim();
  if (!prompt) return { ok: false, error: 'Say what picture to make.' };
  const masked = maskRefusalFor(input);
  if (masked) return { ok: false, error: masked };
  if (prompt.length > 4000) return { ok: false, error: 'The picture request is longer than 4,000 characters.' };
  const op: ImageOp = input.op ?? ((input.references?.length ?? 0) > 0 ? 'edit' : 'generate');
  const count = input.count ?? 1;
  if (!Number.isInteger(count) || count < 1 || count > 4) return { ok: false, error: 'A job makes 1 to 4 pictures.' };
  const format = input.format ?? 'png';
  if (!FORMATS.includes(format)) return { ok: false, error: 'The picture format must be png, jpg or webp.' };
  const references = input.references ?? [];
  if (references.length > MAX_REFERENCES) return { ok: false, error: `Use at most ${MAX_REFERENCES} reference pictures.` };
  for (const bytes of [...references, ...(input.mask ? [input.mask] : [])]) {
    if (bytes.byteLength > MAX_REFERENCE_BYTES) return { ok: false, error: 'A reference picture is larger than 10 MB.' };
    if (!sniffImage(bytes)) return { ok: false, error: 'A reference is not a PNG, JPEG, WebP or GIF picture.' };
  }
  const screen = screenPrompt(prompt, { references: references.length + (input.mask ? 1 : 0) });
  if (!screen.ok) return { ok: false, error: screen.reason };
  const route = chooseRoute({ op, references, count, model: input.model }, deps.availability);
  if ('error' in route) return { ok: false, error: route.error };
  const low = await spaceRefusalFor(deps.freeBytes);
  if (low) return { ok: false, error: low };
  if (route.tier === 'paid') {
    const cap = checkCap(route, { spentUsd: await paidSpentThisMonth(deps.store), capUsd: deps.monthlyPaidCapUsd });
    if (!cap.ok) return { ok: false, error: cap.reason };
  }
  const req = { prompt, op, count, size: input.size, aspect: input.aspect, seed: input.seed, references, mask: input.mask, format, model: route.model.id };
  const job = await createJob(deps, req, route, owner);
  return { ok: true, planned: { job, route } };
}

/** Runs a planned job now when it needs no approval. Paid jobs return as needs_approval until approveJob is called. */
export async function startIfFree(planned: PlannedJob, deps: RunnerDeps): Promise<JobRecord> {
  if (planned.route.needsApproval) return planned.job;
  return runJob(deps, planned.job.id);
}
