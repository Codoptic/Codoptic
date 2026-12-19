import type { CoherenceFinding } from './integrationVerifier';
import type { ValidationRunResult } from './validationRunner';
import type { SubagentResult } from './subagentRunner';
import type { ImplementationContract } from '@/lib/code-space/core';
import { contractBlockers } from './implementationContract';

export interface SupervisorVerdict {
  status: 'verified' | 'needs_review';
  blockers: string[];
  summary: string;
}

export interface SupervisorInput {
  ledgerSize: number;
  coherence: CoherenceFinding[];
  validationRuns: ValidationRunResult[];
  unresolvedEditFailures: string;
  subagentResults?: SubagentResult[];
  /** Why the independent review gave no verdict (it threw, or its reply had no VERDICT line). Always blocks (audit GM-6). */
  reviewUnavailable?: string;
  delegationRequired?: boolean;
  delegationReconciled?: boolean;
  implementationContract?: ImplementationContract;
  browserEvidenceRequired?: boolean;
  browserEvidenceCount?: number;
  /** The coding loop's own outcome. A run that stopped without a successful completion is never verified (GM-1). */
  loopOutcome?: { success: boolean; stopReason?: string };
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

    const skippedValidation = input.validationRuns.filter((run) => run.status === 'skipped');
    onlyManualValidationSkipped =
      skippedValidation.length === input.validationRuns.length &&
      skippedValidation.length === 1 &&
      /manual review/i.test(skippedValidation[0]?.command ?? '');
    if (skippedValidation.length && !onlyManualValidationSkipped) {
      blockers.push(`Validation skipped: ${skippedValidation.map((run) => run.command).join(', ')}.`);
    }

    if (input.coherence.length) {
      const preview = input.coherence.slice(0, 5).map((finding) => `${finding.path} (${finding.kind})`).join(', ');
      blockers.push(`Integration review found ${input.coherence.length} issue(s): ${preview}.`);
    }

    if (input.unresolvedEditFailures.trim()) {
      blockers.push('Unresolved edit_file failures remain on at least one file.');
    }

    const failedSubagents = (input.subagentResults ?? []).filter((result) => !result.success && !isNonBlockingAdvisoryFailure(result));
    if (input.reviewUnavailable) {
      blockers.push(`Independent review did not return a verdict (${input.reviewUnavailable}); review the change before relying on it.`);
    }
    if (failedSubagents.length) {
      blockers.push(`Subagent(s) reported failure: ${failedSubagents.map((result) => result.role).join(', ')}.`);
    }
    if (input.delegationRequired && !input.delegationReconciled) {
      blockers.push('Automatic subagent delegation was required but not reconciled by the parent agent.');
    }
    if (input.loopOutcome && !input.loopOutcome.success) {
      blockers.push(`The agent did not finish the task (${input.loopOutcome.stopReason ?? 'stopped without a successful completion'}); the changes are not verified.`);
    }
    if (input.browserEvidenceRequired && !input.browserEvidenceCount) {
      blockers.push('Browser/UI work requires preview evidence: at least one screenshot plus console/network inspection.');
    }

    blockers.push(...contractBlockers(input.implementationContract));

    const status: SupervisorVerdict['status'] = blockers.length ? 'needs_review' : 'verified';
    // The summary must not claim a validation pass that did not happen: a manual-review sentinel ran nothing
    // (audit GM-2). The verdict for that case is an explicit decision, recorded in audit-log.
    const validationNote = onlyManualValidationSkipped
      ? 'no validation command ran (manual review only)'
      : 'validation green';
    return {
      status,
      blockers,
      summary: status === 'verified' ? `All gates passed: changes applied, integration review clean, ${validationNote}.` : blockers.join(' '),
    };
  }
}

function isNonBlockingAdvisoryFailure(result: SubagentResult): boolean {
  if (!result.advisory) return false;
  // A helper that hit its turn or tool budget is non-blocking by its structured stop reason (audit GM-3).
  if (result.limitReached) return true;
  return /maximum number of agent turns|tool budget|subagent failed; continuing|not a git repository|not git-managed|policy[- ]blocked|read[- ]only|do not edit|cannot modify|forbids tool execution|requires explicit approval|unavailable|not installed|missing optional/i.test(result.summary);
}
