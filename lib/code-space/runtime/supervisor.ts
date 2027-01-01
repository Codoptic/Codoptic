import type { CoherenceFinding } from './integrationVerifier';
import type { ValidationRunResult } from './validationRunner';
import type { SubagentResult } from './subagentRunner';
import type { ImplementationContract } from '@/lib/code-space/core';
import { MANUAL_REVIEW_COMMAND } from './checkCommands';

export const NO_CHECK_FOUND = 'No test or build command was detected, so the change is not verified by a check.';

/** Whether any real check (a test, build, typecheck, lint or script) passed, from the validation runs or the agent's own runs. */
export function hasPassingCheck(validationRuns: ValidationRunResult[], modelChecks: string[] = []): boolean {
  return modelChecks.length > 0 || validationRuns.some((run) => run.status === 'passed' && REAL_CHECK_KINDS.has(run.kind));
}

export interface SupervisorVerdict {
  status: 'verified' | 'needs_review';
  blockers: string[];
  summary: string;
  /** Commands that ran and passed, so the final message can say what was checked. */
  checked: string[];
}

/** Kinds of validation that exercise behaviour. A syntax check or a formatter does not count as a check that ran. */
const REAL_CHECK_KINDS = new Set(['test', 'build', 'typecheck', 'lint', 'e2e', 'script']);

export interface SupervisorInput {
  /** Validation commands the agent ran itself that passed (GM-2). */
  passedChecks?: string[];
  ledgerSize: number;
  coherence: CoherenceFinding[];
  validationRuns: ValidationRunResult[];
  /** Items the run was asked about twice and left without a reason (proofChecks). */
  openProof?: string[];
  unresolvedEditFailures: string;
  subagentResults?: SubagentResult[];
  /** Why the independent review gave no verdict (it threw, or it recorded no verdict). Always blocks (audit GM-6). */
  reviewUnavailable?: string;
  /** What the independent check of the request still finds wrong (independentTests/). */
  independentFaults?: string[];
  /** Why the independent check could not settle its points: it ran and did not finish, or it could not run. Always blocks. */
  independentUnsettled?: string;
  delegationRequired?: boolean;
  delegationReconciled?: boolean;
  implementationContract?: ImplementationContract;
  /** Every changed file is prose or an image (validationBaseline.isDocumentationOnlyChange): no check is required. */
  documentationOnly?: boolean;
  /** The coding loop's own outcome. A run that stopped without a successful completion is never verified (GM-1). */
  loopOutcome?: { success: boolean; stopReason?: string };
  /** Requirements still open or a bug-fix reproduction not passed when the run completed (workTracker.ts). Each blocks verification. */
  openRequirements?: string[];
}

/**
 * Reconcile-before-confirm gate. The run is only `verified` when EVERY gate passes:
 * concrete changes exist, no validation stage failed, integration review is clean, no
 * unresolved edit failures, and no required subagent reported failure. Advisory helper
 * failures that only reflect optional tooling or scoped read-only policy stay as
 * reconciliation notes rather than blocking the parent implementation run.
 */
export class Supervisor {
  reconcile(input: SupervisorInput): SupervisorVerdict {
    const blockers: string[] = [];
    let onlyManualValidationSkipped = false;

    if (input.ledgerSize === 0) {
      blockers.push('No files were changed — implementation runs must produce concrete changes.');
    }

    const failedValidation = input.validationRuns.filter((run) => run.status === 'failed');
    if (failedValidation.length) {
      blockers.push(`Validation failed: ${failedValidation.map((run) => run.command).join(', ')}.`);
    }

    const skippedValidation = input.validationRuns.filter((run) => run.status === 'skipped' && !run.preExisting);
    const preExisting = input.validationRuns.filter((run) => run.preExisting).map((run) => run.command);
    onlyManualValidationSkipped =
      skippedValidation.length === input.validationRuns.length &&
      skippedValidation.length === 1 &&
      skippedValidation[0]?.command === MANUAL_REVIEW_COMMAND;
    if (skippedValidation.length && !onlyManualValidationSkipped) {
      blockers.push(`Validation skipped: ${skippedValidation.map((run) => run.command).join(', ')}.`);
    }

    if (input.coherence.length) {
      const preview = input.coherence.slice(0, 5).map((finding) => `${finding.path} (${finding.kind})`).join(', ');
      blockers.push(`Integration review found ${input.coherence.length} issue(s): ${preview}.`);
    }

    if (input.openProof?.length) {
      blockers.push(`Left open: ${input.openProof.slice(0, 3).join('; ')}${input.openProof.length > 3 ? `; and ${input.openProof.length - 3} more` : ''}.`);
    }

    if (input.unresolvedEditFailures.trim()) {
      blockers.push('Unresolved edit_file failures remain on at least one file.');
    }

    // A read-only helper only advises: what it found went back to the agent, and the critic's recorded verdict is the
    // review gate. Its failure is named in the notes, never read from the wording of its summary (keyword-gate audit #2:
    // "the fallback lock is unavailable" made a real finding non-blocking).
    const failedSubagents = (input.subagentResults ?? []).filter((result) => !result.success && !result.advisory);
    const unfinishedAdvisors = (input.subagentResults ?? []).filter((result) => !result.success && result.advisory).map((result) => result.role);
    if (input.independentFaults?.length) {
      blockers.push(`An independent check found ${input.independentFaults.length} thing${input.independentFaults.length === 1 ? '' : 's'} that ${input.independentFaults.length === 1 ? 'does' : 'do'} not match your request.`);
    }
    if (input.independentUnsettled) {
      blockers.push(unsettledLine(input.independentUnsettled));
    }
    if (input.reviewUnavailable) {
      blockers.push(`Independent review did not return a verdict (${input.reviewUnavailable}); review the change before relying on it.`);
    }
    if (failedSubagents.length) {
      blockers.push(`Subagent(s) reported failure: ${failedSubagents.map((result) => result.role).join(', ')}.`);
    }
    if (input.delegationRequired && !input.delegationReconciled) {
      blockers.push('Automatic subagent delegation was required but not reconciled by the parent agent.');
    }
    blockers.push(...(input.openRequirements ?? []));
    if (input.loopOutcome && !input.loopOutcome.success) {
      const reason = input.loopOutcome.stopReason;
      blockers.push(
        reason === 'completed'
          ? 'The agent says part of the task is not done. Its answer says which part.'
          : `The agent stopped before it finished (${reason ?? 'no successful completion'}), so the changes are not verified.`,
      );
    }

    // GM-2: "verified" needs a real check that passed. A change with no detected test or build is not verified
    // by a check, whether or not a syntax check ran. The reason is shown as a blocker, so the verdict is needs_review.
    const passedChecks = input.validationRuns.filter((run) => run.status === 'passed');
    const modelChecks = input.passedChecks ?? [];
    const checked = Array.from(new Set([
      ...passedChecks.filter((run) => REAL_CHECK_KINDS.has(run.kind)).map((run) => run.command),
      ...modelChecks,
    ]));
    const syntaxOnly = passedChecks.length > 0 && checked.length === 0;
    if (input.ledgerSize > 0 && !checked.length && !blockers.length && !input.documentationOnly) {
      blockers.push(
        syntaxOnly
          ? 'Only a syntax check ran (no test or build command was detected or it did not run), so behaviour is not verified.'
          : preExisting.length
            ? 'No check passed: the checks that ran were already failing before this run, so the change is not verified by a check.'
            : NO_CHECK_FOUND,
      );
    }
    const status: SupervisorVerdict['status'] = blockers.length ? 'needs_review' : 'verified';
    const notes = [
      ...(input.documentationOnly ? ['Only documentation changed, so no build, test or lint applies.'] : []),
      ...(unfinishedAdvisors.length ? [`Read-only helper(s) did not finish: ${Array.from(new Set(unfinishedAdvisors)).join(', ')}.`] : []),
      ...(preExisting.length ? [`Already failing before this run, unchanged by it: ${preExisting.join(', ')}.`] : []),
    ];
    return {
      status,
      blockers,
      checked: Array.from(new Set([...passedChecks.map((run) => run.command), ...modelChecks])),
      summary:
        status === 'verified'
          ? [`All gates passed: changes applied, integration review clean${checked.length ? `, passed: ${checked.join(', ')}` : ''}.`, ...notes].join(' ')
          : [...blockers, ...notes].join(' '),
    };
  }
}

const POINTS_NAMED = 2;
const POINT_CHARS = 90;

/** Two points in full and how many more: with all of them the person read one sentence of five demands, cut off in the middle of a word. */
function unsettledLine(reason: string): string {
  const points = reason.startsWith('not settled: ') ? reason.slice('not settled: '.length).split('; ') : [];
  if (!points.length) return `The independent check could not settle whether this does what you asked: ${reason}.`;
  const short = (point: string) => {
    const text = point.replace(/[.\s]+$/, '');
    return text.length > POINT_CHARS ? `${text.slice(0, POINT_CHARS).replace(/\s+\S*$/, '')}…` : text;
  };
  const more = points.length - POINTS_NAMED;
  return `The independent check could not settle this by calling the code: ${points.slice(0, POINTS_NAMED).map(short).join('; ')}${more > 0 ? `; and ${more} more` : ''}.`;
}
