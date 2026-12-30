import { canChangeRepository, currentLabelAdd, quotedIssueText, startKey, type IssueEvent, type IssueSnapshot } from './trust';
import type { LedgerEntry } from './ledger';
import { RUN_LIVE } from './ledger';

export type StartDecision =
  | { start: true; key: string; eventId: number; actor: string }
  /** `skip` means the ledger should record it as skipped once, so the same label is not checked again on every look. */
  | { start: false; why: string; key?: string; skip?: boolean };

/**
 * Whether an issue starts a run now. Pure: the caller reads the events and the person's permission first, and claims the start
 * in the ledger afterwards, so two looks at once cannot both start it.
 */
export function decideStart(input: { issue: IssueSnapshot; events: readonly IssueEvent[]; label: string; actorPermission: string | undefined; ledger: readonly LedgerEntry[] }): StartDecision {
  const { issue, events, label, actorPermission, ledger } = input;
  if (issue.state.toUpperCase() !== 'OPEN') return { start: false, why: 'the issue is closed' };
  const add = currentLabelAdd(events, label, issue.labels);
  if (!add) return { start: false, why: `no current "${label}" label` };
  const key = startKey(issue.number, add.id);
  if (ledger.some((entry) => entry.key === key)) return { start: false, why: 'already started for this label' };
  if (!add.actor) return { start: false, why: 'the label event names no one', key, skip: true };
  if (!canChangeRepository(actorPermission)) return { start: false, why: `the label was added by ${add.actor}, who cannot change this repository`, key, skip: true };
  if (ledger.some((entry) => entry.issue === issue.number && RUN_LIVE.has(entry.state))) return { start: false, why: 'an earlier run for this issue is still going' };
  return { start: true, key, eventId: add.id, actor: add.actor };
}

/** The prompt a delivery run starts with. The issue text is quoted as data; the rules come first and are not the issue's to change. */
export function issueRunPrompt(issue: Pick<IssueSnapshot, 'number' | 'title' | 'body' | 'url'>, label: string, branch: string): string {
  return [
    `You are working on GitHub issue #${issue.number} for this project. Make the change the issue asks for, within this project's rules and settings.`,
    `Work in this copy, on the branch ${branch}. Run the project's checks and report what you ran and what passed or failed.`,
    `Do not push, do not open a pull request, and never merge, revert or deploy. Codoptic prepares the pull request after the person says yes.`,
    `In your final summary, say what changed and what you did not check.`,
    quotedIssueText(issue, label),
  ].join('\n\n');
}
