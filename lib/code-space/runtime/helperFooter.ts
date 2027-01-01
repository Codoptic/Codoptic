/**
 * The short footer shown beside a helper's report. One fact per line, because small models read it.
 */
import type { HelperCheckLine, HelperCheckStatus } from './helperChecks';

/** Most checks shown; failed ones come first, the rest are counted. */
const MAX_CHECKS_SHOWN = 8;
/** Longest command shown in full; a longer one is cut and marked. */
const MAX_COMMAND_CHARS = 120;

export interface HelperFooterInput {
  /** Every file it changed, including any changed in an earlier attempt that it was continued from. */
  changed: string[];
  /** The checks it ran in this attempt, each with its last result. */
  checks: HelperCheckLine[];
  /** The status of the check that ran last. Defaults to the last line's status. */
  lastRan?: HelperCheckStatus;
  /** Code files changed after the last check ran. */
  changedAfterCheck?: string[];
  /** The helper's state: only 'done' claims success. */
  state: string;
  /** Plain names for the changed files, already shortened. */
  listed: string;
}

const CHECK_WORDS: Record<HelperCheckStatus, string> = {
  passed: 'passed',
  failed: 'failed',
  no_tests: 'ran no tests',
  unfinished: 'did not finish here',
  not_run: 'did not run',
  other_helper: "failed in another helper's files",
};

function shortCommand(command: string): string {
  return command.length > MAX_COMMAND_CHARS ? `${command.slice(0, MAX_COMMAND_CHARS - 1)}…` : command;
}

/**
 * The footer. A helper that claims success is flagged in one line when its most recent check failed, or when it changed files and no
 * check passed. The flag does not refuse the work and does not send it back.
 */
export function helperFooter(input: HelperFooterInput): string {
  const lines = [`Changed files: ${input.changed.length ? input.listed : 'none'}.`];
  if (input.checks.length) {
    const failed = input.checks.filter((check) => check.status === 'failed');
    const rest = input.checks.filter((check) => check.status !== 'failed');
    const shown = [...failed, ...rest].slice(0, MAX_CHECKS_SHOWN);
    for (const check of shown) lines.push(`Check ${CHECK_WORDS[check.status]}: ${shortCommand(check.command)}.`);
    const hidden = input.checks.length - shown.length;
    if (hidden > 0) lines.push(`and ${hidden} more check${hidden === 1 ? '' : 's'}.`);
  } else {
    lines.push('Checks: none recorded.');
  }
  if (input.changedAfterCheck?.length) lines.push(`Changed after its last check: ${input.changedAfterCheck.join(', ')}.`);
  if (input.state === 'done') {
    const last = input.lastRan ?? input.checks[input.checks.length - 1]?.status;
    const anyPassed = input.checks.some((check) => check.status === 'passed');
    if (last === 'failed') lines.push('Not verified: its last check failed.');
    else if (last === 'other_helper') lines.push("Not verified: its last check failed in files another helper is writing.");
    else if (input.changed.length && !anyPassed) lines.push('Not verified: it changed files and no check passed.');
  }
  lines.push(`Not done: ${input.state === 'done' ? 'nothing it reported as left out' : `it ${input.state.replace('_', ' ')}, so the work may be partial`}.`);
  return lines.join('\n');
}
