/**
 * Counts a helper's refused journal calls. The second identical refusal in a row withdraws the journal from that helper: its
 * calls are refused from then on, and the loop does not hold it open. Kept in memory: a restarted helper starts again.
 */

const refusals = new Map<string, { reason: string; count: number }>();
const withdrawn = new Set<string>();

/** Notes a refusal. Returns how many identical refusals in a row it is. */
export function noteRefusal(key: string, reason: string): number {
  const last = refusals.get(key);
  const count = last && last.reason === reason ? last.count + 1 : 1;
  refusals.set(key, { reason, count });
  return count;
}

/** A call that was accepted ends the streak. */
export function clearRefusals(key: string): void {
  refusals.delete(key);
}

export function withdraw(key: string): void {
  withdrawn.add(key);
}

export function isWithdrawn(key: string): boolean {
  return withdrawn.has(key);
}

/** For tests. */
export function resetWithdrawals(): void {
  refusals.clear();
  withdrawn.clear();
}
