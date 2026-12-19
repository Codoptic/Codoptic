/**
 * Which approval cards hold a run. Kept free of server imports so the headless CLI and the bench client can use it.
 *
 * Trust questions (a folder's instruction files, its command hooks) are asked through the approval card, but the run
 * does not wait for them: it continues with those files shown as data, and an approval applies to the next run. A
 * client that cannot answer approvals must not stop for one of these.
 */
export const TRUST_TOOL = 'trust_workspace';
/** The trust question for a repository's command hooks (audit H-01). */
export const HOOK_TRUST_TOOL = 'trust_hooks';

/** True for the trust questions: they do not hold the run, and the approve and reject routes answer them without running a tool. */
export function isTrustPrompt(name: string): boolean {
  return name === TRUST_TOOL || name === HOOK_TRUST_TOOL;
}

/** True when a run is waiting for this approval to continue. */
export function approvalHoldsRun(tool: string): boolean {
  return !isTrustPrompt(tool);
}
