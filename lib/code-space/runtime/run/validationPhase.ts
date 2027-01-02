import { checkVerdict, faultLines, faultsForAgent, independentRound, markOf, requestText, RUN_ROUNDS } from '../independentTests/round';
import { commandRanIn, noChecksAsked, noteCommandRun, noteTestRuns, skipIndependentCheck } from '../independentTests/skipRule';
import { runEffortFor } from '../runEffort';
import { hashContent } from '../patchReview';
import { keepProposals, proposalsToRevert, wasOnlyProposed } from '../keepProposals';
import { isTestPath } from '../completionEvidence';
import { planBuildList } from '../buildList';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { reportUndeliveredSteerBeforeEnd } from '../steerQueue';
import { type TerminalCommand } from '../terminalPolicy';
import {
  createRunRevertCheckpoint,
  formatUnresolvedEditFailures,
  ToolExecutor,
  type CodeAgentContext,
  type LedgerEntry,
} from '../toolExecutor';
import {
  CodeAgentLoop,
  openProof,
  buildCodeSystemPrompt,
  buildCodeSeedMessage,
  type CodeAgentLoopOptions,
  type CodeAgentLoopResult,
} from '../codeAgentLoop';
import { SubagentRunner } from '../subagentRunner';
import { type DelegationReport } from '../delegationPlanner';
import { createAgentEvent, type AgentEventType } from '../events';
import { getCodeSpaceStore } from '../serverStore';
import { type FileCheckpoint } from '../checkpointManager';
import { IntegrationVerifier } from '../integrationVerifier';
import { progressiveOrder, type ValidationRunResult } from '../validationRunner';
import { changedOnlyDocumentation, markPreExistingFailures } from '../validationBaseline';
import { shouldFactCheckDocumentation, shouldRunTestWriter, shouldRunVerificationHelpers, wroteItsOwnTests } from '../verificationPolicy';
import { buildCleanCriticPrompt, buildFactCheckPrompt, checkResults, criticShards, factCheckBudgetMs, factCheckShards, verdictOf } from '../cleanCritic';
import { HookRunner } from '../hookRunner';
import { NO_CHECK_FOUND, Supervisor, hasPassingCheck } from '../supervisor';
import { MANUAL_REVIEW_COMMAND } from '../checkCommands';
import { assertWritableTarget } from '../patchApply';
import { finishCancelled } from './shared';
import { sanitizeAgentDisplayText } from '@/lib/code-space/agent/displaySanitizer';
import { buildCodeFinalResponse, verdictLead } from '../responsePolicy';
import { didRealWork, proposeRunLearning } from '../learning/proposeLessons';
import { guardPath } from '@/lib/security/pathGuard';
import {
  loadPendingValidation,
  removePendingValidation,
  type PendingValidationRecord,
} from '../pendingValidation';
import { assessContextSufficiency } from '../workflowPolicy';
import { createImplementationContract } from '../implementationContract';
import { WorkTracker } from '../workTracker';
import { extractBuildPlanPath } from '@/lib/code-space/planBuild';
import { shareRunChanges } from '../workspaceLock';
import { ContextLedger } from '../contextLedger';
import { BrowserController } from '../browserController';
import { runScreenCheck, type ScreenShot } from '../screenCheck/runScreenCheck';
import { brokenForAgent, useFeature, type UseResult } from '../screenCheck/useFeature';
import { triedNote } from './helperNotes';
import { describeScreenshot } from '../screenCheck/describeScreenshot';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { ToolBudget } from '../toolBudget';
import { writeFileAtomic } from '../atomicWrite';
import { createRunSpendMeter, type SpendMeter } from '../spendMeter';
import { type ProviderSession } from '@/lib/agent/providers';
import { AgentRuntimeEmit, AgentRuntimeRequest, ResumeValidationRequest } from './schemas';
import { removeRunTestScripts, removeScratchFiles } from '../agentScratch';
import {
  buildAggregatedDiff,
  readPlanMarkdown,
  missionFor,
  resolveProviderCredentials,
  streamAnswer,
} from './shared';
import type { RuntimeHost } from './host';
import { EXTRA_CHECKS_UNFINISHED_NOTE, reviewConcernNote, reviewUnavailableReason } from './helperNotes';

/**
 * The loop options of a validate-and-repair run that resumes after an approval. They carry the run's spend meter and the
 * session's mission, as a first run's do: without them the repair turns were never counted against the run's dollar and token
 * limits or the mission's totals (QA2 F2). A mission with no meter is refused, since its spend would go uncounted.
 */
export function resumeLoopOptions(input: {
  session: ProviderSession;
  budget: ToolBudget;
  signal: AbortSignal | undefined;
  spend: SpendMeter | undefined;
  root: string;
  sessionId: string | undefined;
}): CodeAgentLoopOptions {
  const mission = missionFor({ sessionId: input.sessionId }, input.root);
  if (mission && !input.spend) throw new Error('A resumed run with a mission needs a spend meter; its spend would not be counted.');
  return { session: input.session, budget: input.budget, signal: input.signal, spend: input.spend, mission };
}


const MAX_LISTED = 20;
const bulletList = (items: string[]) => [...items.slice(0, MAX_LISTED).map((item) => `- ${item}`), ...(items.length > MAX_LISTED ? [`- and ${items.length - MAX_LISTED} more`] : [])].join('\n');

/**
 * Validation + repair + supervisor phase. Extracted from finishCode so it can be invoked both
 * inline and (now) by the resume endpoint after the user confirms the pre-validation diff gate.
 */
export async function runValidationPhase(
  host: RuntimeHost,
  params: {
    projectName: string;
    root: string;
    prompt: string;
    runId: string;
    todos: string[];
    validationCommands: TerminalCommand[];
    ctx: CodeAgentContext;
    loop: CodeAgentLoop;
    loopOptions: CodeAgentLoopOptions;
    subagentRunner: SubagentRunner;
    delegationReport?: DelegationReport;
    loopSummary?: string;
    loopOutcome?: { success: boolean; stopReason?: string };
    emit: AgentRuntimeEmit;
    emitRuntime: (type: AgentEventType, payload: unknown) => Promise<void>;
    signal?: AbortSignal;
  },
): Promise<void> {
  const {
    projectName,
    root,
    prompt,
    runId,
    todos,
    validationCommands: wantedCommands,
    ctx,
    loop,
    loopOptions,
    subagentRunner,
    emit,
    emitRuntime,
    signal,
  } = params;
  // "Don't run anything" from the person: no check of any kind is run, and the run says so at the end.
  const noRun = noChecksAsked(ctx.personSaid);
  const validationCommands = noRun ? [] : wantedCommands;
  if (noRun) await emitRuntime('validation.completed', { command: 'checks', status: 'skipped', reason: 'the person asked for no checks to be run' });
  const store = getCodeSpaceStore();
  const persistCheckpoint = async (checkpoint: FileCheckpoint) => {
    await store.upsert('checkpoints', {
      id: checkpoint.id,
      projectId: checkpoint.projectId,
      runId: checkpoint.runId,
      reason: checkpoint.reason,
      snapshotRef: checkpoint.snapshotRef,
      createdAt: checkpoint.createdAt,
    });
  };

  await emitRuntime('plan.updated', { phase: 'validating' });
  await host.coworking.transition(
    runId,
    'validating',
    'Validation and supervisor reconciliation are running.',
  );
  await emitRuntime('coworking.phase.changed', { runId, phase: 'validating' });
  const verifier = new IntegrationVerifier(host.validation, subagentRunner);

  // Step 1: review the cumulative diff for integration coherence.
  const coherence = await verifier.reviewDiffCoherence(ctx);
  emit({ type: 'integration_review', findings: coherence.findings });
  await emitRuntime('integration.reviewed', { findings: coherence.findings });

  // Step 2: run validation progressively (syntax → typecheck → lint → test → e2e → build). A change to prose or images
  // alone cannot pass or fail a build, test or lint, so nothing runs: on re-bench round 1 a SPEC.md-only run was sent to
  // repair a build it never touched.
  const documentationOnly = await changedOnlyDocumentation(root, Array.from(ctx.ledger.keys()));
  if (documentationOnly) await emitRuntime('validation.completed', { command: 'checks', status: 'skipped', reason: 'only documentation changed' });

  // The pages a change reaches are opened in a browser (screenCheck/). A failure the run caused goes to repair like a failed
  // command; one that was there before is reported only. The picture is described once per run, and only the first time.
  let pictureDescribed = false;
  const runScreenChecks = async (): Promise<ValidationRunResult[]> => {
    if (documentationOnly || noRun || signal?.aborted) return [];
    // The live view opens itself on this event, so it is sent with the first real page, not before one is known to exist.
    let opened = false;
    const outcome = await runScreenCheck({
      root,
      runId,
      changedPaths: Array.from(ctx.ledger.keys()),
      browser: ctx.browser ?? new BrowserController(),
      terminal: ctx.terminal ?? new TerminalRunner(),
      signal,
      onScreenshot: async (shot: ScreenShot) => {
        if (!opened) {
          opened = true;
          await emitRuntime('browser.preview.started', { url: shot.url });
        }
        ctx.artifacts.set(shot.artifact.artifactId, shot.artifact);
        ctx.contextLedger?.addArtifact('browser', shot.artifact);
        await emitRuntime('browser.screenshot.created', { artifact: shot.artifact, url: shot.url, title: shot.title });
      },
      onConsole: async (sessionId, lines) => {
        await emitRuntime('browser.console.message', {
          sessionId,
          messages: lines.slice(-50).map((line) => ({ level: line.level, text: line.text.slice(0, 500) })),
          omitted: Math.max(0, lines.length - 50),
        });
      },
    });
    const cache = baselineCache(ctx);
    let results = await markPreExistingFailures({ root, results: outcome.results, commands: outcome.commands, ledger: ctx.ledger, cache, signal, runCommand: outcome.rerun });
    // A failed page with no before-change comparison cannot be told apart from the change's own, so the output says so.
    results = results.map((result) =>
      result.status === 'failed' && !cache.has(result.command)
        ? { ...result, output: `${result.output}\nBefore-change comparison: not taken, so this may have been there before the change.` }
        : result,
    );
    if (!pictureDescribed && loopOptions.session && outcome.shots.length && !signal?.aborted) {
      pictureDescribed = true;
      const shot = outcome.shots.find((item) => item.failed) ?? outcome.shots[0]!;
      const text = await describeScreenshot({ session: loopOptions.session, shot, signal }).catch(() => null);
      const note = text ? `\nWhat the ${shot.width}px picture shows (described by the model): ${text}` : `\nThe ${shot.width}px picture could not be described.`;
      results = results.map((result) => (result.command === `screen check ${shot.route}` ? { ...result, output: `${result.output}${note}` } : result));
    }
    for (const result of results) {
      emit({ type: 'validation_result', id: `validation:${runId}:screen:${result.command}`, command: result.command, status: result.status, output: result.output, durationMs: result.durationMs });
      await emitRuntime(result.status === 'failed' ? 'validation.failed' : 'validation.completed', { command: result.command, status: result.status });
    }
    return results;
  };

  let validationRuns = documentationOnly
    ? []
    : [
        ...(await runAndEmitValidation(host, root, runId, progressiveOrder(validationCommands), signal, emit, emitRuntime, ctx)),
        ...(await runScreenChecks()),
      ];

  // Structure for the learning step after the run (learning/proposeLessons.ts): corrections made, and a failed check that later passed.
  const failedBeforeRepair = validationRuns.some((run) => run.status === 'failed');
  let corrections = 0;
  let leftFailing = new Set<string>();
  const repair = async () => {
    await emitRuntime('plan.updated', { phase: 'repairing' });
    const outcome = await host.repairLoop.run({
      loop,
      ctx,
      loopOptions,
      initialResults: validationRuns,
      runValidation: () =>
        verifier
          .progressiveValidate(root, runId, validationCommands, signal, Array.from(ctx.ledger.keys()))
          .then((results) => withBaseline(host, root, runId, ctx, validationCommands, results, signal))
          .then(async (results) => [...results, ...(await runScreenChecks())]),
      emit,
      emitRuntime,
      runId,
    });
    corrections += outcome.attempts;
    validationRuns = outcome.results;
    leftFailing = new Set(validationRuns.flatMap((run) => (run.status === 'failed' ? [run.command] : [])));
  };
  // Failures first, reviewers after: they read the code as it will stay. Sent out while the run's own tests failed, three
  // reviewers spent five minutes finding out why, and the author got the failure only after that (27 Dec 2026, cut off by the clock).
  if (host.repairLoop.shouldRepair(validationRuns) && ctx.ledger.size) await repair();

  // Step 3: generate + run focused test scripts via a test-writer subagent (in .agent/tests/<runId>/),
  // then a clean-context critic, for a large change that is not comments only.
  const helperPolicy = documentationOnly
    ? { run: false, reason: 'only documentation changed' }
    : shouldRunVerificationHelpers(Array.from(ctx.ledger.values()));
  // The run already wrote tests and ran them: a second test author costs minutes and adds little. The critic still runs.
  const ownTests = wroteItsOwnTests(Array.from(ctx.ledger, ([filePath, entry]) => ({ path: filePath, existedBefore: entry.existedBefore, deleted: entry.deleted })));
  const suiteGreen = validationRuns.some((run) => run.kind === 'test' && run.status === 'passed');
  const testScripts = helperPolicy.run && shouldRunTestWriter(Array.from(ctx.ledger.values()), { ownTests, suiteGreen })
    ? await verifier.generateAndRunTestScripts(ctx, runId, prompt)
    : { folder: '', scripts: [] as string[], result: undefined };
  if (!helperPolicy.run)
    await emitRuntime('review.completed', { skipped: true, reason: helperPolicy.reason });
  let criticConcern = '';
  let reviewUnavailable: string | undefined;
  // The check of the request runs beside the reviewers. After them, it made a finished rebuild wait another seven minutes (re-bench
  // proof-7), and a run that both found fault with was sent back twice.
  const goalChecked = Boolean(ctx.independent);
  let readersDone = () => {};
  const readers = new Promise<void>((resolve) => { readersDone = resolve; });
  const checkedBeside = documentationOnly || noRun || goalChecked || !helperPolicy.run || skipIndependentCheck(ctx, ctx, markOf(ctx))
    ? null
    : independentRound(ctx, { session: loopOptions.session, prompt, validation: validationCommands, signal, readers }).catch(() => null);
  if (helperPolicy.run)
    try {
      const { files } = await buildAggregatedDiff(
        root,
        Array.from(ctx.ledger.entries()).map(([filePath, entry]) => ({
          path: filePath,
          beforeContent: entry.beforeContent,
          afterContent: entry.afterContent,
          deleted: entry.deleted,
        })),
      );
      // The diff in parts of whole files, each with its own critic, all at once: one critic over a 20-file rebuild
      // was given the first 24 KB, a lockfile and two services, and judged the change on them (re-bench sys8).
      const { manifest, shards } = criticShards(files);
      const acceptance = ctx.implementationContract?.requirements.map((item) => item.text) ?? [];
      const tests = checkResults(validationRuns);
      await emitRuntime('review.started', { critic: 'clean-context', parts: shards.length });
      const reviews = await Promise.all((shards.length ? shards : [{ diff: '', files: [], part: 1, parts: 1 }]).map(async (shard) => {
        if (signal?.aborted) return { shard, verdict: verdictOf(undefined), summary: '' };
        try {
          const critic = await subagentRunner.spawn({
            role: 'critic',
            task: buildCleanCriticPrompt({ diff: shard.diff, acceptance, tests, request: prompt, manifest, part: shard.part, parts: shard.parts }),
            readOnly: true,
          });
          return { shard, verdict: verdictOf(critic.verdict), summary: critic.summary };
        } catch {
          return { shard, verdict: verdictOf(undefined), summary: '' };
        }
      }));
      const concerns = reviews.flatMap(({ shard, verdict }) =>
        verdict.status === 'concerns' ? [shard.parts > 1 ? `In ${shard.files.join(', ')}: ${verdict.concern}` : verdict.concern] : [],
      );
      const unknown = reviews.filter(({ verdict }) => verdict.status === 'unknown').length;
      const status = concerns.length ? 'concerns' : unknown ? 'unknown' : 'pass';
      if (concerns.length) criticConcern = concerns.join('\n\n');
      // No recorded verdict means the review said nothing usable; it must not read as a pass (audit GM-6).
      else if (unknown) reviewUnavailable = reviewUnavailableReason('no-verdict');
      ctx.contextLedger?.add({
        kind: 'decision',
        summary: `critic: ${status === 'concerns' ? criticConcern.slice(0, 2_000) : status}`,
        status: status === 'pass' ? 'passed' : status === 'concerns' ? 'failed' : 'skipped',
      });
      await emitRuntime('review.completed', {
        summary: reviews.length > 1
          ? `review of ${reviews.length} parts: ${reviews.length - concerns.length - unknown} passed, ${concerns.length} with concerns, ${unknown} without a verdict`
          : reviews[0]?.summary ?? '',
        success: unknown === 0,
        verdict: status,
        transcript: false,
      });
    } catch (error) {
      reviewUnavailable = reviewUnavailableReason('failed', error instanceof Error ? error.message : String(error));
      await emitRuntime('review.completed', { skipped: true, reason: reviewUnavailable });
    }
  readersDone();
  // Before anything changes the files again.
  const beside = await checkedBeside;

  // Stop-hook style nudge (audit GM-2): files changed, nothing failed, and no test, build or typecheck passed
  // (neither the validation runs nor the agent's own run_command). Send the model back once to run a targeted
  // check or a small repro, then validate again. Capped at one nudge so a model that cannot run anything is not held.
  if (
    ctx.ledger.size &&
    !documentationOnly &&
    // Asked to run nothing, the person is told the change is not checked; the agent is not sent to check it.
    !noRun &&
    !signal?.aborted &&
    !validationRuns.some((run) => run.status === 'failed') &&
    !hasPassingCheck(validationRuns, ctx.passedChecks)
  ) {
    await emitRuntime('review.started', { nudge: 'no-check' });
    await loop.continueWith(
      'Validation did not run a test, build or typecheck for this change, so it is not verified yet. Run one targeted check now: a single relevant test file, a small repro script, or the project\'s build or typecheck if one exists. If nothing can be run here, say so in your final summary and name what was not verified. Do not change code unless a check fails.',
      ctx,
      loopOptions,
    );
    validationRuns = [...(await runAndEmitValidation(host, root, runId, progressiveOrder(validationCommands), signal, emit, emitRuntime, ctx)), ...(await runScreenChecks())];
  }

  // Documentation that describes the code is fact-checked against it: no check can fail on prose, and the blind-judged
  // specs showed unchecked claims as the gap to Claude. Advisory: a checker that records nothing blocks nothing.
  // The documents in any change are checked, not only a documentation-only change: re-bench sys3 changed one test line
  // beside a 1,502-line SPEC.md, the check was skipped, and the blind judge found a wrong input cap and wrong counts.
  const changedDocuments = Array.from(ctx.ledger.entries()).filter(([filePath, entry]) => !entry.deleted && isProse(filePath));
  if (!signal?.aborted && shouldFactCheckDocumentation(changedDocuments.map(([, entry]) => entry))) {
    try {
      const shards = factCheckShards(changedDocuments.map(([filePath, entry]) => ({ path: filePath, text: entry.afterContent })));
      await emitRuntime('review.started', { critic: 'fact-check', parts: shards.length });
      const testFiles = await projectTestFiles(root);
      // Each part has its own checker, all at once: one checker over a whole 73 KB spec read a few files and passed
      // claims it had not opened (re-bench sys8).
      const budgetMs = factCheckBudgetMs();
      const deadline = budgetMs ? AbortSignal.timeout(budgetMs) : undefined;
      const verdicts = await Promise.all(shards.map(async (shard) => {
        // One checker failing leaves its part without a verdict; the other parts' findings still count.
        if (signal?.aborted || deadline?.aborted) return { shard, verdict: verdictOf(undefined) };
        try {
          const checker = await subagentRunner.spawn({
            role: 'critic',
            task: buildFactCheckPrompt({ shard, testFiles }),
            readOnly: true,
            verdictEvidence: { minChecks: shard.minChecks },
            signal: deadline,
          });
          return { shard, verdict: verdictOf(checker.verdict) };
        } catch {
          return { shard, verdict: verdictOf(undefined) };
        }
      }));
      const concerns = verdicts.flatMap(({ shard, verdict }) =>
        verdict.status === 'concerns' ? [`${shard.parts > 1 ? `${shard.path}, part ${shard.part} of ${shard.parts}` : shard.path}:\n${verdict.concern}`] : [],
      );
      const unchecked = verdicts.filter(({ verdict }) => verdict.status === 'unknown').length;
      const status = concerns.length ? 'concerns' : unchecked ? 'unknown' : 'pass';
      if (concerns.length) {
        const text = concerns.join('\n\n');
        criticConcern = criticConcern ? `${criticConcern}\n\nFact-check of the documentation: ${text}` : text;
      }
      const summary = `fact-check of ${shards.length} part${shards.length === 1 ? '' : 's'}: ${verdicts.length - concerns.length - unchecked} passed, ${concerns.length} with concerns, ${unchecked} without a verdict`;
      ctx.contextLedger?.add({ kind: 'decision', summary: concerns.length ? `${summary}. ${concerns.join(' ').slice(0, 2_000)}` : summary, status: status === 'pass' ? 'passed' : status === 'concerns' ? 'failed' : 'skipped' });
      await emitRuntime('review.completed', { summary, success: unchecked === 0, verdict: status, transcript: false });
    } catch (error) {
      await emitRuntime('review.completed', { skipped: true, reason: `fact-check failed: ${error instanceof Error ? error.message : String(error)}` });
    }
  }

  // A reviewer's concern goes back to the agent, as a reviewer's comment does in a pull request. It used to reach only
  // the final message: in re-bench round 4 the critic named the failing function exactly, and nothing acted on it.
  // The agent gets one turn to check it, fix it if it holds or say why not, and validation runs again.
  let summary = params.loopSummary ?? '';
  // A goal's own rounds are over by now: what they left open is reported, not sent back again.
  let concernSentBack = false;
  // What the reviewers and the check found goes back together: one turn of the agent, one validation.
  const foundBeside = beside?.result.status === 'failed' ? faultsForAgent(beside.result) : '';
  const followUp = await followUpOnReviewerConcern({ concern: criticConcern, found: foundBeside, ctx, loop, loopOptions, signal, emitRuntime });
  if (followUp) {
    concernSentBack = true;
    corrections += 1;
    if (followUp.summary.trim()) summary = followUp.summary;
    // Still prose only after the fix: nothing to build or test (the follow-up may have touched code, then it does).
    if (!(await changedOnlyDocumentation(root, Array.from(ctx.ledger.keys()))))
      validationRuns = [...(await runAndEmitValidation(host, root, runId, progressiveOrder(validationCommands), signal, emit, emitRuntime, ctx)), ...(await runScreenChecks())];
  }

  // The turns since may have broken something. What failed before them, and could not be fixed then, is not tried again.
  if (ctx.ledger.size && validationRuns.some((run) => run.status === 'failed' && !leftFailing.has(run.command))) await repair();

  // Not beside the reviewers: it writes its probes into the project and puts the original files back for a moment to compare.
  // Last, on the code as it will be left: does it do what was asked? Its author's tests cannot say, and neither can a review of the diff.
  // Nothing changed since it ran beside the reviewers: that result stands.
  // A small change whose project tests passed after its last edit is not checked again; the record says why (round.ts, skipRule.ts).
  const skippedCheck = documentationOnly || noRun || ctx.independent?.mark === markOf(ctx) ? null : skipIndependentCheck(ctx, ctx, markOf(ctx));
  if (skippedCheck) await emitRuntime('review.completed', { critic: 'independent-tests', skipped: true, reason: `Skipped: ${skippedCheck}.` });
  let independent = documentationOnly || noRun || skippedCheck ? null : await independentRound(ctx, { session: loopOptions.session, prompt, validation: validationCommands, signal, ...(foundBeside && followUp ? { answer: followUp.summary } : {}) });
  // What was not written at all is asked for once on top: the rounds are for what is wrong in what is there.
  const rounds = RUN_ROUNDS + (independent?.result.lacking ? 1 : 0);
  for (let round = foundBeside && followUp ? 1 : 0; round < rounds && independent?.result.status === 'failed' && !goalChecked && !signal?.aborted; round += 1) {
    corrections += 1;
    const fixed = await loop.continueWith(faultsForAgent(independent.result), ctx, loopOptions);
    if (fixed.summary.trim()) summary = fixed.summary;
    if (signal?.aborted) break;
    validationRuns = [...(await runAndEmitValidation(host, root, runId, progressiveOrder(validationCommands), signal, emit, emitRuntime, ctx)), ...(await runScreenChecks())];
    independent = await independentRound(ctx, { session: loopOptions.session, prompt, validation: validationCommands, answer: fixed.summary, signal });
  }
  // What only shows on a page is tried on the page, as the person will. What does not work goes back once.
  const tryOnPage = async (): Promise<UseResult | null> => {
    const session = loopOptions.session;
    if (documentationOnly || noRun || signal?.aborted || !session || ctx.autonomy === 'suggest_only') return null;
    const status = (title: string, state: 'running' | 'success' | 'warning') => emit({ type: 'agent_status', status: { id: `status:${runId}:use`, title, phase: 'independent_check', status: state, createdAt: Date.now() } });
    await status('Trying it in a browser', 'running');
    await emitRuntime('review.started', { critic: 'browser-use' });
    const used = await useFeature({ session, root, runId, request: requestText(prompt, ctx.personSaid), changedPaths: Array.from(ctx.ledger.keys()), browser: ctx.browser ?? new BrowserController(), terminal: ctx.terminal ?? new TerminalRunner(), signal }).catch((error: unknown): UseResult | null => (signal?.aborted ? null : { status: 'unavailable', tried: [], note: error instanceof Error ? error.message : String(error) }));
    const broken = used?.tried.filter((item) => item.verdict === 'broken').length ?? 0;
    const title = !used ? 'No page to try' : used.status === 'unavailable' ? `Not tried in a browser: ${used.note}` : broken ? `Tried in a browser: ${broken} of ${used.tried.length} did not work` : `Tried in a browser: ${used.tried.filter((item) => item.verdict === 'works').length} of ${used.tried.length} work`;
    await emitRuntime('review.completed', { critic: 'browser-use', summary: title, success: used?.status !== 'unavailable', verdict: broken ? 'concerns' : used?.status === 'done' ? 'pass' : 'unknown', tried: used?.tried, transcript: false });
    await status(title, broken || used?.status === 'unavailable' ? 'warning' : 'success');
    return used;
  };
  let used = await tryOnPage();
  if (used?.tried.some((item) => item.verdict === 'broken') && !signal?.aborted) {
    corrections += 1;
    const fixed = await loop.continueWith(brokenForAgent(used), ctx, loopOptions);
    if (fixed.summary.trim()) summary = fixed.summary;
    if (!signal?.aborted) {
      validationRuns = [...(await runAndEmitValidation(host, root, runId, progressiveOrder(validationCommands), signal, emit, emitRuntime, ctx)), ...(await runScreenChecks())];
      used = await tryOnPage();
    }
  }
  const independentFaults = [
    ...(independent?.result.status === 'failed' ? faultLines(independent.result) : []),
    ...(used?.tried ?? []).filter((item) => item.verdict === 'broken').map((item) => `${item.asked} ${item.seen}`.slice(0, 400)),
  ];

  // Re-review coherence after any repair edits shifted the diff.
  const finalCoherence = await verifier.reviewDiffCoherence(ctx);

  const revertCheckpoint = await createRunRevertCheckpoint(ctx);
  if (revertCheckpoint) await persistCheckpoint(revertCheckpoint);

  const filesChanged = Array.from(ctx.ledger.keys());
  const completionHooks = new HookRunner().runAll(ctx, filesChanged, validationRuns, [
    ...finalCoherence.findings.map((finding) => `${finding.path}: ${finding.message}`),
  ]);
  for (const hook of completionHooks) {
    ctx.contextLedger?.add({
      kind: 'decision',
      summary: `${hook.hook}: ${hook.summary}`,
      status:
        hook.status === 'passed' ? 'passed' : hook.status === 'blocked' ? 'failed' : 'skipped',
    });
    await emitRuntime('coworking.hook.completed', hook);
  }
  if (ctx.contextLedger) {
    await host.coworking.persistLedger(runId, ctx.contextLedger);
    await emitRuntime('coworking.ledger.persisted', {
      runId,
      entries: ctx.contextLedger.list().length,
    });
  }

  // A Stop pressed during validation ends the run as cancelled. Without this check the supervisor ran and
  // emitted run.completed after run.cancelled (audit CL-1).
  if (signal?.aborted) {
    await finishCancelled(ctx, emit, emitRuntime);
    return;
  }
  // Read again here: the repairs and the review above may have closed an item or opened one.
  const proof = documentationOnly || ctx.autonomy === 'suggest_only' ? [] : await openProof(ctx, prompt);
  const openItems = proof.filter((item) => !ctx.leftAsIs?.has(item.path)).map((item) => item.text);
  const reasoned = proof.filter((item) => ctx.leftAsIs?.has(item.path)).map((item) => `${item.text}. The agent's reason: ${ctx.leftAsIs!.get(item.path)}`);
  // Supervisor reconciles every gate before confirmation — verified only when all pass.
  const verdict = new Supervisor().reconcile({
    openRequirements: ctx.work?.blockers() ?? [],
    // Directories are not in the ledger, so a folder-only run already has ledgerSize 0 and is blocked (audit GM-8, not reproduced).
    ledgerSize: ctx.ledger.size,
    documentationOnly,
    coherence: finalCoherence.findings,
    validationRuns,
    // Root Cause vs Logic: blocked completion hooks were added here, and the completion hook repeats the
    // integration findings, so every integration finding also appeared as "Unresolved edit_file
    // failures". Each hook condition already has its own supervisor gate.
    openProof: openItems,
    unresolvedEditFailures: formatUnresolvedEditFailures(ctx),
    subagentResults: [
      ...(params.delegationReport?.results ?? []),
      ...(testScripts.result ? [testScripts.result] : []),
    ],
    reviewUnavailable,
    independentFaults,
    // A check that ran and did not settle, or could not run where the request has points, blocks: "no fault" is not "held".
    independentUnsettled: documentationOnly || noRun || skippedCheck ? undefined : (() => {
      const outcome = checkVerdict(independent, ctx.agreedPoints?.length ?? 0, ctx.autonomy);
      return outcome.kind === 'unsettled' ? outcome.reason : undefined;
    })(),
    delegationRequired: params.delegationReport?.plan.required,
    delegationReconciled: params.delegationReport ? params.delegationReport.reconciled : true,
    implementationContract: ctx.implementationContract,
    loopOutcome: params.loopOutcome,
    passedChecks: ctx.passedChecks,
  });
  const sanitizedVerdictBlockers = verdict.blockers.map(
    (blocker) => sanitizeAgentDisplayText(blocker) || blocker,
  );
  emit({ type: 'supervisor_verdict', status: verdict.status, blockers: sanitizedVerdictBlockers });
  await emitRuntime('supervisor.verdict', {
    status: verdict.status,
    blockers: sanitizedVerdictBlockers,
  });

  const terminalPhase = verdict.status === 'verified' ? 'verified' : 'needs_review';
  todos.forEach((_, index) =>
    emit({
      type: 'todo_updated',
      todoId: `todo:${runId}:${index}`,
      done: verdict.status === 'verified' || index < 3,
    }),
  );

  // The one place a run's closing words are written. When the verdict is not verified, what failed comes first, by command, so the
  // agent's own words (which may say "done") cannot stand alone above a failed build.
  const answer = [
    // Only when something changed: with no change there is nothing to be unverified. What is said depends on whether a command ran anyway.
    noRun && ctx.ledger.size ? (commandRanIn(ctx) ? 'Codoptic ran no checks, because you asked for none. The change is not verified.' : 'Nothing was run, because you asked for no checks. The change is not verified.') : '',
    verdict.status === 'needs_review' ? verdictLead({ blockers: sanitizedVerdictBlockers }, validationRuns) : '',
    buildCodeFinalResponse({
      projectName,
      files: filesChanged.map((filePath) => ({
        path: filePath,
        explanation: ctx.ledger.get(filePath)?.deleted ? 'Removed.' : 'Edited.',
      })),
      // The first line has said it already.
      validationRuns: verdict.status === 'needs_review' && sanitizedVerdictBlockers[0] === NO_CHECK_FOUND ? validationRuns.filter((run) => run.command !== MANUAL_REVIEW_COMMAND) : validationRuns,
      agentChecks: ctx.passedChecks,
      summary,
      checkpointRef: revertCheckpoint?.id,
    }),
    independentFaults.length ? `An independent check of the result found:\n${bulletList(independentFaults)}` : '',
    triedNote(independent?.result, used),
    openItems.length ? `Still open after two reminders:\n${bulletList(openItems)}` : '',
    reasoned.length ? `Left as it is, for you to check:\n${bulletList(reasoned)}` : '',
    // One blocker at most, in the user's terms (the rest are in the run details); helper test scripts
    // are removed when the run ends, so their folder is not worth naming.
    verdict.status === 'needs_review' || !criticConcern || concernSentBack
      ? ''
      : reviewConcernNote(criticConcern),
    // An advisory helper that ran out of turns is not a blocker, so the run would read as clean; say what was not checked (GM-3).
    testScripts.result && !testScripts.result.success && testScripts.result.advisory
      ? EXTRA_CHECKS_UNFINISHED_NOTE
      : '',
  ]
    .filter(Boolean)
    .join('\n\n');
  await host.coworking.transition(
    runId,
    verdict.status === 'verified' ? 'complete' : 'syncing',
    verdict.status === 'verified'
      ? 'Supervisor verified all completion gates.'
      : 'Supervisor requires user review before completion.',
    sanitizedVerdictBlockers,
  );
  await emitRuntime('coworking.phase.changed', {
    runId,
    phase: verdict.status === 'verified' ? 'complete' : 'syncing',
    blockers: sanitizedVerdictBlockers,
  });
  await streamAnswer(answer, emit, emitRuntime);
  await emitRuntime('run.completed', {
    status: terminalPhase,
    phase: terminalPhase,
    filesChanged,
    checkpointId: revertCheckpoint?.id,
    // The run list and the phone show this: a run that needs a look must not read as a clean finish.
    ...(terminalPhase === 'needs_review' ? { summary: sanitizedVerdictBlockers[0] ?? 'Needs your review.' } : {}),
  });
  emit({ type: 'agent_done', summary: answer, filesChanged });
  // The learning step runs after the result is reported, in the background: it never delays the run or fails it, and an empty
  // answer stores nothing. Its proposals wait for a person (learning/learningDecisions.ts).
  const recovered = Array.from(ctx.recoveredChecks ?? []);
  const endedClean = validationRuns.every((run) => run.status !== 'failed');
  // Most failures are met and fixed inside the run, by the checks the agent runs itself; the end-of-run validation then passes first time.
  const failedThenPassed = endedClean && (recovered.length > 0 || (failedBeforeRepair && validationRuns.some((run) => run.status === 'passed')));
  const learningSignals = { filesChanged: filesChanged.length, corrections, failedThenPassed };
  if (didRealWork(learningSignals) && loopOptions.session) {
    void proposeRunLearning({
      root,
      session: loopOptions.session,
      input: {
        runId,
        request: prompt,
        answer,
        files: filesChanged,
        checks: [
          ...recovered.map(([command, output]) => ({ command, status: 'failed', output })),
          ...validationRuns.map((run) => ({ command: run.command, status: run.status, output: run.status === 'failed' ? run.output : undefined })),
        ],
        decisions: ctx.contextLedger?.list('decision').map((entry) => entry.summary) ?? [],
        corrections,
        failedThenPassed,
      },
    }).catch(() => undefined);
  }
}

/**
 * Resume a code run after the user confirms (or cancels) the pre-validation diff gate.
 * On confirm: reconstructs a minimal code context (ledger from the persisted snapshot +
 * current disk content) and runs the validation/repair/supervisor phase. On cancel: reverts
 * every applied change. Provider credentials come from the resume request, not from disk.
 */
export async function resumeValidation(
  host: RuntimeHost,
  request: ResumeValidationRequest,
  emit: AgentRuntimeEmit,
  signal?: AbortSignal,
): Promise<void> {
  const guarded = guardPath(request.projectRoot);
  if (!guarded.ok) throw new Error(guarded.reason ?? 'Invalid project root');
  const root = guarded.resolved;
  const record = await loadPendingValidation(request.runId);
  if (!record || record.projectRoot !== root) {
    throw new Error(
      'No pending diff confirmation was found for this run. It may have expired or already been processed.',
    );
  }
  const runId = record.runId;
  const projectId = request.projectName || record.projectName;
  const emitRuntime = reportUndeliveredSteerBeforeEnd(runId, async (type: AgentEventType, payload: unknown) => {
    const event = await host.events.append(
      createAgentEvent({ type, projectId, sessionId: record.sessionId, runId, payload }),
    );
    await emit({ type: 'structured_event', event });
  });

  await emitRuntime('run.created', { mode: 'code', resumed: true, decision: request.decision });

  if (request.decision === 'cancel') {
    const proposed = (await wasOnlyProposed(record)) ? await proposalsToRevert(record) : null;
    await revertPendingChanges(host, proposed ? { ...record, files: proposed.revert } : record, emit, emitRuntime);
    await removePendingValidation(runId);
    const answer = proposed
      ? [
          proposed.revert.length ? `Undid ${proposed.revert.length} change(s) that had been kept, and dropped the rest.` : 'Dropped the proposed changes. Nothing had been written.',
          proposed.left.length ? `Left as they are, because they were edited since: ${proposed.left.join(', ')}.` : '',
        ].filter(Boolean).join(' ')
      : `Reverted ${record.files.length} change(s). Validation was not run.`;
    await streamAnswer(answer, emit, emitRuntime);
    await emitRuntime('run.completed', {
      status: 'cancelled',
      phase: 'cancelled',
      filesChanged: [],
    });
    emit({ type: 'agent_done', summary: answer, filesChanged: [] });
    return;
  }

  const credentials = await resolveProviderCredentials(root, {
    providerId: request.providerId,
    apiKey: request.apiKey,
    endpoint: request.endpoint,
  } as AgentRuntimeRequest);
  if (!credentials.apiKey && request.providerId !== 'local') {
    throw new Error(
      `The "${request.providerId}" provider is not configured; cannot run validation/repair.`,
    );
  }

  const proposed = await wasOnlyProposed(record);
  const kept = proposed ? await keepProposals(record, request.decided) : { ok: true as const, files: record.files, checkpoint: null };
  if (!kept.ok) {
    // The record stays, so the person can still decide; the page keeps its card on this status.
    await streamAnswer(kept.reason, emit, emitRuntime);
    const diff = await buildAggregatedDiff(root, record.files);
    emit({ type: 'diff_confirmation_required', runId, sessionId: record.sessionId, awaitingConfirmation: true, filesChanged: record.files.map((file) => file.path), files: diff.files, unifiedDiff: diff.unifiedDiff, isGit: diff.isGit, summary: kept.reason });
    await emitRuntime('run.completed', { status: 'awaiting_review', phase: 'awaiting_diff_confirmation', filesChanged: record.files.map((file) => file.path) });
    return;
  }
  if (!kept.files.length) {
    await removePendingValidation(runId);
    const answer = 'None of the changes were kept, so there was nothing to check.';
    await streamAnswer(answer, emit, emitRuntime);
    await emitRuntime('run.completed', { status: 'cancelled', phase: 'cancelled', filesChanged: [] });
    emit({ type: 'agent_done', summary: answer, filesChanged: [] });
    return;
  }

  const validationCommands = await host.validation.detectValidationCommands(root);
  const context = await host.context.collectProjectContext(root, record.prompt, {
    mode: 'code',
    openTabs: [],
    attachments: [],
    limitHint: 50,
  });
  const sufficiency = assessContextSufficiency({
    mode: 'code',
    prompt: record.prompt,
    context,
    validationCommands,
  });

  const store = getCodeSpaceStore();
  const persistCheckpoint = async (checkpoint: FileCheckpoint) => {
    await store.upsert('checkpoints', {
      id: checkpoint.id,
      projectId: checkpoint.projectId,
      runId: checkpoint.runId,
      reason: checkpoint.reason,
      snapshotRef: checkpoint.snapshotRef,
      createdAt: checkpoint.createdAt,
    });
  };

  // The requirement ledger of the interrupted run, so the verdict still sees what was left open (workTracker.ts).
  const work = await WorkTracker.open(root, record.sessionId, createImplementationContract(
    record.prompt,
    await readPlanMarkdown(root, extractBuildPlanPath(record.prompt)),
  ));
  const ctx: CodeAgentContext = {
    root,
    runId,
    projectId,
    sessionId: record.sessionId,
    autonomy: 'auto_safe_tools',
    emit,
    emitRuntime,
    ledger: new Map<string, LedgerEntry>(),
    patchHistory: [],
    implementationContract: work.contract,
    work,
    proposedFiles: new Set<string>(),
    proposedLedger: new Map(),
    editFailures: new Map(),
    // Nothing is read yet. The first message only outlines a few evidence files, and counting the whole bundle as read let a
    // resumed run replace finished files with shorter ones it wrote blind.
    readFiles: new Set<string>(),
    scratchFiles: new Set<string>(),
    artifacts: new Map(),
    checkpoints: [],
    contextLedger: new ContextLedger(runId),
    ...runEffortFor(request),
    browser: new BrowserController(),
    registry: createDefaultToolRegistry(),
    permission: new PermissionManager(),
    terminal: new TerminalRunner(),
    onCheckpoint: persistCheckpoint,
    signal,
    spendMeter: createRunSpendMeter(request.providerId),
  };
  shareRunChanges(root, runId, ctx.ledger);
  emit({ type: 'coverage_updated', contract: ctx.implementationContract! });

  // Rebuild the ledger from the persisted snapshot, refreshing afterContent from disk so the
  // coherence/syntax review reflects exactly what is on disk right now.
  for (const file of kept.files) {
    let after = file.afterContent;
    try {
      after = await fs.readFile(path.join(root, file.path), 'utf8');
    } catch {
      if (file.deleted) after = '';
    }
    ctx.ledger.set(file.path, {
      beforeContent: file.beforeContent,
      afterContent: after,
      deleted: file.deleted,
      existedBefore: file.existedBefore,
    });
    emit({ type: 'file_applied', filePath: file.path, beforeContent: file.beforeContent, afterContent: after, deleted: file.deleted, hash: hashContent(after) });
  }
  work.noteKept(kept.files.map((file) => file.path));
  if (kept.checkpoint) {
    ctx.checkpoints.push(kept.checkpoint);
    await persistCheckpoint(kept.checkpoint);
    await emitRuntime('checkpoint.created', { checkpointId: kept.checkpoint.id, files: kept.checkpoint.files.map((file) => file.path) });
  }

  const budget = new ToolBudget(request.maxToolCalls);
  const session: ProviderSession = {
    id: request.providerId,
    model: request.model,
    endpoint: credentials.endpoint,
    apiKey: credentials.apiKey || 'local',
    thinking: request.thinking,
    ...(runEffortFor(request).effort ? { effort: runEffortFor(request).effort } : {}),
  };
  const loopOptions = resumeLoopOptions({ session, budget, signal, spend: ctx.spendMeter, root, sessionId: record.sessionId });
  const subagentRunner = new SubagentRunner(ctx, session, projectId);
  ctx.spawnSubagent = (subRequest) => subagentRunner.spawn(subRequest);
  ctx.planBuildList = (started) => planBuildList(session, { root: ctx.root, request: ctx.userRequest ?? '', started, read: ctx.readFiles }, signal, (usage) => ctx.spendMeter?.record(usage));

  const loop = new CodeAgentLoop(new ToolExecutor(ctx.registry, ctx.permission));
  loop.seed(
    buildCodeSystemPrompt(projectId, record.instructionPaths),
    await buildCodeSeedMessage(
      root,
      record.prompt,
      context,
      validationCommands.map((command) => ({
        command: command.command,
        args: command.args,
        reason: command.reason,
      })),
      sufficiency,
      request.model,
    ) + keptFilesNote(kept.files),
  );

  const todos = host.planning.buildTodos('code', context);
  try {
    await runValidationPhase(host, {
      projectName: projectId,
      root,
      prompt: record.prompt,
      runId,
      todos,
      validationCommands,
      ctx,
      loop,
      loopOptions,
      subagentRunner,
      emit,
      emitRuntime,
      signal,
    });
  } finally {
    // As at the end of any other run: throwaway checks do not stay in the project.
    await removeRunTestScripts(root, runId);
    await removeScratchFiles(root, ctx.scratchFiles ?? []);
  }
  await removePendingValidation(runId);
}

/**
 * Tells the agent, which starts afresh after Keep, what it did before. It found its own files on disk and took them for the project's: it
 * left two tests it had written minutes earlier contradicting each other, because it may not change "existing" tests (2 January 2027).
 */
export function keptFilesNote(files: ReadonlyArray<{ path: string; existedBefore?: boolean; deleted?: boolean }>): string {
  const made = files.filter((file) => file.existedBefore === false && !file.deleted).map((file) => file.path);
  const changed = files.filter((file) => file.existedBefore !== false || file.deleted).map((file) => file.path);
  const tests = made.filter((file) => isTestPath(file));
  return [
    '',
    '',
    'You have already worked on this request. The person looked at the changes you proposed and kept them, so they are on disk now:',
    ...(made.length ? [`- Files you wrote, which were not there before: ${made.join(', ')}`] : []),
    ...(changed.length ? [`- Files that were there before and that you changed: ${changed.join(', ')}`] : []),
    ...(tests.length ? [`The tests you wrote (${tests.join(', ')}) are yours, not existing tests: where one expects something the request does not ask for, or contradicts another of them, correct it.`] : []),
    'What is left is to make the checks pass and finish what the request still lacks.',
  ].join('\n');
}

/** Restore every file captured in a pending-validation record to its pre-run content. */
export async function revertPendingChanges(
  host: RuntimeHost,
  record: PendingValidationRecord,
  emit: AgentRuntimeEmit,
  emitRuntime: (type: AgentEventType, payload: unknown) => Promise<void>,
): Promise<void> {
  for (const file of record.files) {
    const absolute = path.join(record.projectRoot, file.path);
    try {
      // The same writable-target rules as apply: no symlink, no directory, inside the project (audit PA-4).
      await assertWritableTarget(record.projectRoot, absolute, file.path);
      if (file.existedBefore) {
        await fs.mkdir(path.dirname(absolute), { recursive: true });
        // Replaced in one step, so a reader (or a crash) never sees half a file; the mode is kept, since the rename
        // would otherwise give the file the default one and drop an executable bit (QA2 F7).
        const mode = await fs.stat(absolute).then((info) => info.mode & 0o777, () => undefined);
        await writeFileAtomic(absolute, file.beforeContent, mode);
      } else if (file.sha256) {
        // A made file: removed only while its bytes are the ones the agent wrote. A file the person changed stays.
        const now = await fs.readFile(absolute).catch(() => null);
        if (now && createHash('sha256').update(now).digest('hex') !== file.sha256) {
          await emitRuntime('file.revert.failed', { path: file.path, message: 'changed since it was made, so it was left as it is' });
          continue;
        }
        await fs.rm(absolute, { force: true });
      } else {
        await fs.rm(absolute, { force: true });
      }
      await emitRuntime('file.reverted', { path: file.path });
    } catch (error) {
      await emitRuntime('file.revert.failed', {
        path: file.path,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
  void emit;
}

/** The project's test files as git tracks them, for the fact-check to read first; empty outside a git repository. */
async function projectTestFiles(root: string): Promise<string[]> {
  try {
    const { stdout } = await promisify(execFile)('git', ['ls-files', '-z'], { cwd: root, timeout: 30_000, maxBuffer: 32 * 1024 * 1024 });
    return stdout.split('\0').filter((file) => file && isTestPath(file)).sort();
  } catch {
    return [];
  }
}

/** Prose a reader relies on: Markdown and the other documentation formats (not images, not MDX, which docs sites compile). */
function isProse(filePath: string): boolean {
  return /\.(?:md|markdown|rst|adoc|asciidoc)$/i.test(filePath);
}

const baselines = new WeakMap<CodeAgentContext, Map<string, ValidationRunResult>>();
/** Baseline results last for the run: repair attempts re-validate, and the untouched tree does not change between them. */
function baselineCache(ctx: CodeAgentContext): Map<string, ValidationRunResult> {
  let cache = baselines.get(ctx);
  if (!cache) baselines.set(ctx, (cache = new Map()));
  return cache;
}

/** A check that fails the same way without the run's changes is not the run's to repair (validationBaseline.ts). */
function withBaseline(
  host: RuntimeHost,
  root: string,
  runId: string,
  ctx: CodeAgentContext,
  commands: TerminalCommand[],
  results: ValidationRunResult[],
  signal: AbortSignal | undefined,
): Promise<ValidationRunResult[]> {
  return markPreExistingFailures({
    root,
    results,
    commands,
    ledger: ctx.ledger,
    cache: baselineCache(ctx),
    signal,
    runCommand: async (command) => (await host.validation.runValidationCommands(root, runId, [command], signal))[0],
  });
}

export async function runAndEmitValidation(
  host: RuntimeHost,
  root: string,
  runId: string,
  validationCommands: TerminalCommand[],
  signal: AbortSignal | undefined,
  emit: AgentRuntimeEmit,
  emitRuntime: (type: AgentEventType, payload: unknown) => Promise<void>,
  ctx?: CodeAgentContext,
): Promise<ValidationRunResult[]> {
  if (ctx && noChecksAsked(ctx.personSaid)) return [];
  const validationRuns = await host.validation.runValidationCommands(
    root,
    runId,
    validationCommands,
    signal,
    {
      onStart: async (command) => {
        const display = [command.command, ...command.args].join(' ');
        emit({
          type: 'agent_status',
          status: {
            id: `status:${runId}:validation:${command.kind}`,
            title: `Running ${command.kind}`,
            detail: display,
            phase: 'validating',
            status: 'running',
            createdAt: Date.now(),
          },
        });
        await emitRuntime('validation.started', { command: display, kind: command.kind });
      },
      onChunk: async (chunk) => {
        emit({
          type: 'terminal_chunk',
          chunk: chunk.chunk,
          stream: chunk.stream,
          command: chunk.command,
        });
        await emitRuntime('terminal.output', {
          command: chunk.command,
          stream: chunk.stream,
          chunk: chunk.chunk,
        });
      },
    },
    // The changed files let the syntax fallback check them when no test or build exists (GM-2).
    ctx ? Array.from(ctx.ledger.keys()) : [],
  ).then((results) => (ctx ? withBaseline(host, root, runId, ctx, validationCommands, results, signal) : results));
  if (ctx) noteTestRuns(ctx, markOf(ctx), validationRuns);
  if (ctx && validationRuns.length) noteCommandRun(ctx);
  for (const result of validationRuns) {
    if (ctx) {
      if (result.artifact)
        ctx.contextLedger?.addArtifact(
          'validation',
          result.artifact,
          `${result.command}: ${result.status}`,
        );
    }
    emit({
      type: 'validation_result',
      id: `validation:${runId}:${result.kind}`,
      command: result.command,
      status: result.status,
      output: result.output,
      durationMs: result.durationMs,
      artifactId: result.artifact?.artifactId,
    });
    await emitRuntime(result.status === 'failed' ? 'validation.failed' : 'validation.completed', {
      command: result.command,
      status: result.status,
      artifact: result.artifact,
    });
  }
  return validationRuns;
}

/**
 * Gives a reviewer's concern back to the agent for one turn: check it, fix it if it holds, or say why not. Nothing is
 * sent when there is no concern, nothing changed or the run was stopped. Returns the agent's turn, or undefined.
 */
export async function followUpOnReviewerConcern(args: {
  concern: string;
  /** What the check of the request found, ready to send. */
  found?: string;
  ctx: Pick<CodeAgentContext, 'ledger'>;
  loop: Pick<CodeAgentLoop, 'continueWith'>;
  loopOptions: CodeAgentLoopOptions;
  signal?: AbortSignal;
  emitRuntime: (type: AgentEventType, payload: unknown) => Promise<void>;
}): Promise<CodeAgentLoopResult | undefined> {
  if (!(args.concern || args.found) || !args.ctx.ledger.size || args.signal?.aborted) return undefined;
  await args.emitRuntime('review.started', { followUp: args.concern ? 'reviewer-concern' : 'independent-tests' });
  const concern = args.concern && `An independent reviewer of this change reported: ${args.concern}\nCheck whether it holds. If it does, fix it and run a check that shows the fix. If it does not, say why in your final summary.`;
  return args.loop.continueWith(
    [concern, args.found].filter(Boolean).join('\n\n'),
    args.ctx as CodeAgentContext,
    args.loopOptions,
  );
}

/** Runs `work` over the items, at most `limit` at a time, keeping the items' order in the results. */