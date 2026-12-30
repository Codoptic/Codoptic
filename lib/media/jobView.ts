/**
 * What the picture line on the chat may show of a job: its words, its stage, the seconds so far and whether it can be
 * stopped. Never a file path: the picture is read through the owner's own route, not from this view.
 */
import type { JobRecord } from './store';

export const TERMINAL = ['done', 'failed', 'refused', 'cancelled', 'interrupted'] as const;

export interface JobView {
  id: string;
  owner: JobRecord['owner'];
  tier: JobRecord['tier'];
  model: string;
  prompt: string;
  status: JobRecord['status'];
  progress: string;
  seconds: number;
  terminal: boolean;
  canStop: boolean;
  count: number;
  outputs: Array<{ index: number; format: string }>;
  /** The estimated cost in US dollars, or null when the price is not known. Shown before a paid picture is sent. */
  estimateUsd: number | null;
  /** True while the picture waits for the person's yes. */
  needsApproval: boolean;
  error?: string;
}

export function jobView(job: JobRecord, nowMs: number): JobView {
  const terminal = (TERMINAL as readonly string[]).includes(job.status);
  const started = Date.parse(job.createdAt);
  return {
    id: job.id,
    owner: job.owner,
    tier: job.tier,
    model: job.model,
    prompt: job.prompt,
    status: job.status,
    progress: job.progress,
    seconds: Number.isFinite(started) ? Math.max(0, Math.round((nowMs - started) / 1000)) : 0,
    terminal,
    canStop: !terminal,
    count: job.count,
    outputs: job.outputs.map((output, index) => ({ index: index + 1, format: output.format })),
    estimateUsd: job.estimate.totalUsd ?? null,
    needsApproval: job.status === 'needs_approval',
    ...(job.error ? { error: job.error } : {}),
  };
}
