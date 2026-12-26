import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import type { AgentEventType } from './events';
import type { ValidationRunResult } from './validationRunner';
import type { CodeAgentLoop, CodeAgentLoopOptions } from './codeAgentLoop';
import type { CodeAgentContext } from './toolExecutor';
import { RepairStateMachine } from './repairStateMachine';
import type { LedgerEntry } from './tools/context';

export interface RepairRunResult {
  /** Validation results after the final repair attempt (or the initial run if none needed). */
  results: ValidationRunResult[];
  /** Number of repair attempts actually performed. */
  attempts: number;
  repaired: boolean;
  stopReason?: RepairStopReason;
}

export interface RepairRunParams {
  loop: CodeAgentLoop;
  ctx: CodeAgentContext;
  loopOptions: CodeAgentLoopOptions;
  initialResults: ValidationRunResult[];
  runValidation: () => Promise<ValidationRunResult[]>;
  emit: (event: AgentSSEEvent) => void | Promise<void>;
  emitRuntime: (type: AgentEventType, payload: unknown) => Promise<void>;
  runId: string;
  maxAttempts?: number;
  repeatedFailureLimit?: number;
  /** A reviewer's concern, given to the first repair attempt with the failures. */
  reviewerNote?: string;
}

/** Why the repair loop stopped while something still failed, for the run record. */
export type RepairStopReason = 'declined' | 'no-change' | 'returned-to-earlier-code' | 'repeated-failure' | 'attempt-ceiling' | 'budget' | 'cancelled';

const MAX_FEEDBACK_OUTPUT = 4000;

/**
 * Real review/test/fix cycle. When validation fails, the failing command + output
 * is fed back into the SAME live tool loop so the model reads, edits, and fixes,
 * then validation is re-run. Repeats up to a bounded attempt count.
 */
export class RepairLoop {
  constructor(private readonly maxAttempts = Infinity) {}

  shouldRepair(results: ValidationRunResult[]): boolean {
    return results.some((result) => result.status === 'failed');
  }

  /**
   * Repairs until validation passes or the attempts stop making progress. Progress is measured on the code, not on
   * how the failure looks: an attempt that changed no file, or that brought the changed files back to a state an
   * earlier attempt already had, ends the loop; so does the same failure (same assertions, same values) repeated
   * `repeatedFailureLimit` times. There is no count of attempts unless one is given. A fixed count of two attempts stopped re-bench
   * round 4's writer-score run mid-fix, with the agent one edit from green.
   */
  async run(params: RepairRunParams): Promise<RepairRunResult> {
    let results = params.initialResults;
    let attempts = 0;
    let stopReason: RepairStopReason | undefined;
    const maxAttempts = params.maxAttempts ?? this.maxAttempts;
    const state = new RepairStateMachine(params.repeatedFailureLimit ?? 3);
    const seenCode = new Set<string>([codeState(params.ctx)]);

    // Attempts in a row that changed nothing. One is asked again: a reply that only talked is not proof there is no fix.
    let idle = 0;

    while (this.shouldRepair(results)) {
      if (params.loopOptions.signal?.aborted) {
        stopReason = 'cancelled';
        break;
      }
      if (params.loopOptions.budget.turnsExhausted() || params.loopOptions.budget.mutationBudgetExhausted()) {
        stopReason = 'budget';
        break;
      }
      if (attempts >= maxAttempts) {
        stopReason = 'attempt-ceiling';
        break;
      }

      const failures = results.filter((result) => result.status === 'failed');
      const decisions = failures.map((failure) => state.observe(failure));
      const blocker = decisions.find((decision) => decision.blocker)?.blocker;
      for (const decision of decisions) {
        params.ctx.contextLedger?.add({
          kind: 'repair',
          command: decision.fingerprint.command,
          summary: `${decision.fingerprint.category} failure fingerprint ${decision.fingerprint.hash} seen ${decision.count} time(s): ${decision.fingerprint.anchor}`,
          status: decision.blocker ? 'failed' : 'pending',
        });
      }
      if (blocker) {
        stopReason = 'repeated-failure';
        await params.emitRuntime('review.completed', { attempts, repaired: false, stillFailing: failures.map((result) => result.command), blocker });
        break;
      }
      attempts += 1;
      await params.emitRuntime('review.started', { attempt: attempts, failedCommands: failures.map((result) => result.command) });

      for (const failure of failures) {
        if (failure.artifact) params.ctx.artifacts.set(failure.artifact.artifactId, failure.artifact);
      }

      const before = codeState(params.ctx);
      const feedback = [
        ...(idle ? ['Your last attempt changed no file, so the failure stands. Read the file named in it and change it.'] : []),
        this.buildFeedback(failures, attempts, attempts === 1 ? params.reviewerNote : undefined),
      ].join('\n\n');
      const turn = await params.loop.continueWith(feedback, params.ctx, params.loopOptions);
      const after = codeState(params.ctx);
      // Completing with success: false is the model's answer that this failure is not one its change can fix.
      const declined = Boolean(turn?.completed && !turn.success);
      if (declined && after === before) {
        stopReason = 'declined';
        break;
      }
      if (after === before) {
        idle += 1;
        if (idle < 2 && attempts < maxAttempts) continue;
        stopReason = 'no-change';
        break;
      }
      idle = 0;

      results = await params.runValidation();
      for (const result of results) {
        await params.emit({ type: 'validation_result', id: `validation:${params.runId}:repair${attempts}:${result.kind}`, command: result.command, status: result.status, output: result.output });
        await params.emitRuntime(result.status === 'failed' ? 'validation.failed' : 'validation.completed', { command: result.command, status: result.status, artifact: result.artifact, repairAttempt: attempts });
      }
      await params.emitRuntime('review.comment.created', { attempt: attempts, stillFailing: results.filter((result) => result.status === 'failed').map((result) => result.command) });
      if (declined && this.shouldRepair(results)) {
        stopReason = 'declined';
        break;
      }
      if (this.shouldRepair(results) && seenCode.has(after)) {
        stopReason = 'returned-to-earlier-code';
        break;
      }
      seenCode.add(after);
    }

    const repaired = attempts > 0 && !this.shouldRepair(results);
    await params.emitRuntime('review.completed', { attempts, repaired, stopReason, stillFailing: results.filter((result) => result.status === 'failed').map((result) => result.command) });
    return { results, attempts, repaired, ...(repaired || !this.shouldRepair(results) ? {} : { stopReason }) };
  }

  private buildFeedback(failures: ValidationRunResult[], attempt: number, reviewerNote?: string): string {
    const blocks = failures.map((failure) => {
      const output = failure.output.length > MAX_FEEDBACK_OUTPUT ? `${failure.output.slice(0, MAX_FEEDBACK_OUTPUT)}\n…[truncated; read full output via read_artifact id=${failure.artifact?.artifactId ?? 'n/a'}]` : failure.output;
      const before = failure.outputBefore?.trim()
        ? `Without your changes this command failed too, though differently, so it was not passing before this task. It ended:\n${failure.outputBefore.trim().slice(-2_000)}`
        : '';
      return [`Command: ${failure.command} → FAILED`, failure.artifact ? `artifactId: ${failure.artifact.artifactId}` : '', 'Output:', output, before].filter(Boolean).join('\n');
    });
    return [
      `Validation failed (repair attempt ${attempt}). Find the cause in the output below and fix what your change broke. A failure that comes from this machine (a missing variable, service or tool) or from code the task did not ask you to change is not yours to fix: do not edit that code to get the check through. Call attempt_completion with success: false and say what is wrong.`,
      '',
      blocks.join('\n\n'),
      '',
      ...(reviewerNote ? [`An independent reviewer of this change also reported: ${reviewerNote}`, 'Check whether it holds and fix it if it does.', ''] : []),
      'After fixing, the validation commands will be run again. When done, call attempt_completion.',
    ].join('\n');
  }
}

/** The changed files as they stand: path, deletion and content, in path order. */
function codeState(ctx: CodeAgentContext): string {
  const ledger = ctx.ledger as Map<string, LedgerEntry> | undefined;
  if (!ledger) return '';
  let hash = 5381;
  for (const [filePath, entry] of Array.from(ledger.entries()).sort(([a], [b]) => a.localeCompare(b))) {
    const part = `${filePath}\u0000${entry.deleted ? 'deleted' : entry.afterContent}\u0001`;
    for (let index = 0; index < part.length; index += 1) hash = (hash * 33) ^ part.charCodeAt(index);
  }
  return `${ledger.size}:${(hash >>> 0).toString(16)}`;
}
