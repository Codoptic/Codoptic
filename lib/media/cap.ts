import type { JobStore, JobRecord } from './store';

/** Paid pictures this calendar month: the estimate of each paid job that was sent. Unknown prices add nothing here. */
export async function paidSpentThisMonth(store: JobStore, now: Date = new Date()): Promise<number> {
  const jobs = await store.list();
  let total = 0;
  for (const job of jobs) {
    if (!isSentPaid(job) || !job.sentAt) continue;
    const sent = new Date(job.sentAt);
    if (sent.getFullYear() !== now.getFullYear() || sent.getMonth() !== now.getMonth()) continue;
    total += job.estimate.totalUsd ?? 0;
  }
  return total;
}

function isSentPaid(job: JobRecord): boolean {
  return job.tier === 'paid' && job.sentAt !== undefined;
}

/**
 * Checks a paid picture against the monthly cap. With a cap set, a price that is not known is refused, because the cap cannot
 * be checked; nothing is sent until the price is confirmed or the cap is removed.
 */
export function checkCap(route: { estimate: { totalUsd: number | null } }, state: { spentUsd: number; capUsd: number | undefined }): { ok: true } | { ok: false; reason: string } {
  if (state.capUsd === undefined) return { ok: true };
  const total = route.estimate.totalUsd;
  if (total === null) return { ok: false, reason: `The price is not known, so the monthly cap of $${state.capUsd} cannot be checked. Nothing was sent.` };
  if (state.spentUsd + total > state.capUsd) {
    return { ok: false, reason: `This picture would take this month's paid pictures over the $${state.capUsd} cap (spent so far $${state.spentUsd.toFixed(2)}). Nothing was sent.` };
  }
  return { ok: true };
}
