/**
 * Whether a set of versions costs money. A paid model is asked about first, with the estimate, and waits for a yes. Free and
 * local models are not asked.
 * Browser code uses this too, so it reads no file and no server module.
 */

/** Providers that cost nothing to the person. Kept in step with the analytics ledger's list of providers that are not paid. */
const NO_MONEY = new Set(['freerouter', 'nvidia', 'local', 'plan', 'unknown']);

/** A request that names no provider runs on the default one, FreeRouter (as sessionFromBody does), so it is not paid. */
export function isPaidProvider(providerId: string | undefined): boolean {
  if (!providerId) return false;
  return !NO_MONEY.has(providerId);
}
