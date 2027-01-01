import { splitCardBlock } from '@/lib/mcpApps/cardContext';
import { neverAsks, withAccess } from './fullAccess';
import { effortPayload } from './runEffort';
import { stopJobsOf } from './backgroundJobs';
import { takeAsleep } from './tools/waitTool';
import { armWake, cancelWake } from './wakes/dispatcher';
import { trustThisFolder } from './trustThisFolder';
import { browserRunEnded } from '@/lib/browser-bridge/session';
import { clearContinuation, saveContinuation } from './sessionContinuation';
import type { CodeSpaceClarifyingQuestion } from '@/lib/code-space/core';
import { modelAcceptsImages } from '@/lib/agent/providers/vision';
import { providerFailureKind } from '@/lib/agent/providers/retry';
import { keepAwake } from '@/lib/power/keepAwake';
import { closeGoalRun, closeRunRecord } from './run/goalDriver';
import { isOutage } from './goalJudge';
import { getProviderDefaultModel } from '@/lib/agent/utils/provider-models';
import { checkpointRunTime, createGoal, createRun, DEFAULT_GOAL_HOURS, withoutGoal, goalFromRequest, goalView, loadGoal, loadRun, startRunClock, updateGoal, updateOwnRecord, updateRun, type GoalRecord } from './goalStore';
import { requestMcpServerApproval, unapprovedMcpServers } from './mcp/approvalPrompt';
import { guardPath } from '@/lib/security/pathGuard';
import { normalizeCodeSpaceAgentMode, type CodeSpaceAgentMode } from '@/lib/code-space/agentModes';
import { registerRunAbort, composeAbortSignals, clearRunAbort, getRunAbortSignal } from './runAbortRegistry';
import { describeActiveRuns } from './runClients';
import { RUN_LIMIT_MESSAGE_PREFIX } from '@/lib/code-space/runLimitMessage';
import { createRunState, transitionRunState, type CodeSpaceRunPhase } from './runState';
import { extractBuildPlanPath } from '@/lib/code-space/planBuild';
import { answersSaid, askedFor } from '@/lib/code-space/clarificationAnswers';
import { splitAttached } from '@/lib/remote/attachmentLimits';
import { storePictures, withFiles, AttachmentsSchema, storeAttachments } from '@/lib/remote/attachments';
import { PageEventLog } from './pageEvents';
import { storesUnchanged } from './eventStore';
import { acquireWorkspaceLock, releaseWorkspaceLock } from './workspaceLock';
import { finishSessionCopy, startSessionCopy, type SessionCopyStart } from './sessionCopy';
import { isRepositoryTop } from './worktreeManager';
import { loadPendingValidation } from './pendingValidation';
import { PublicError } from './publicErrors';
import { redactSecretText } from '@/lib/security/secrets';
import { allRunRecords, readRunRecord, RunRecorder, titleOf } from './runIndex';
import { releaseRunSlot, tryReserveRunSlot } from './runCapacity';
import { createAgentEvent, type AgentEventType } from './events';
import { loadKnowledgeGraph, knowledgeGraphSignals } from './knowledgeGraph';
import { ContextGraphEngine, type ContextAttachment } from './contextGraphEngine';
import { assessContextSufficiency } from './workflowPolicy';
import { classifySandboxError, formatSandboxDenied, sandboxStatus } from './sandboxRuntime';
import { clearSessionApprovals } from './pendingToolApproval';
import { InstructionLoader } from './instructionLoader';
import { PlanningEngine } from './planningEngine';
import { ValidationRunner } from './validationRunner';
import { RepairLoop } from './repairLoop';
import { getEventStore, type EventStore } from './eventStore';
import { MemoryManager } from './memoryManager';
import { CoworkingRunManager } from './coworkingRunManager';
import type { AgentRuntimeEmit, AgentRuntimeRequest, ResumeValidationRequest } from './run/schemas';
import { emitTool } from './run/shared';
import { ensureKnowledgeGraph } from './run/knowledge';
import { finishAsk } from './run/askMode';
import { finishPlan } from './run/planMode';
import { finishCode } from './run/codeMode';
import { resumeValidation } from './run/validationPhase';
import { ensureAgentStateExcluded } from './localGitExclude';
import { describeProviderFailure } from './providerFailureText';
import { clearSteerQueue, reportUndeliveredSteerBeforeEnd, takeUndeliveredSteer } from './steerQueue';
import { pausedPlanPrompt } from './planThreadStore';
import { checkPlanVersionCurrent, isSafePlanPath } from './planVersions';
import { unregisterLiveRunThread } from './liveRunThreads';
import { requestHookTrust, requestWorkspaceTrust } from './trustPrompt';
import { describeHooks, loadUserHooks, runInstructionsLoadedHooks, runInterruptHooks, runMessageDisplayHooks, runPostModelSwitchHooks, runPreModelSwitchHooks, runPromptHooks, runStopFailureHooks, unrunHookEvents } from './userHooks';
import { expandSlashCommands, userCommandsRoot } from './customCommands';
import { planWorkflowFlow } from './workflows/workflowChat';
import { mcpWorkspaceTrusted } from './mcp/runtime';
import { expandServerPrompt, expandServerResources } from './mcp/serverPrompts';
import { resolveRunSkills } from './skillLoader';
import { mergeExtraDirs } from './extraDirs';
import { loadExtraDirs } from './sessionExtraDirs';
import { listSkillCatalog } from './skills';
import { instructionHash } from './workspaceTrust';
import { disposeRunPtySessions } from './ptySessionManager';
import type { RuntimeHost } from './run/host';
import { newRunId } from './runId';

export {
  AgentRuntimeRequestSchema,
  ResumeValidationRequestSchema,
  RuntimeAttachmentSchema,
  RuntimeMessageSchema,
  type AgentRuntimeEmit,
  type AgentRuntimeRequest,
  type ResumeValidationRequest,
} from './run/schemas';
export { runtimeSourceFingerprintForTests } from './run/shared';

export function findOriginalPlanPrompt(
  messages: AgentRuntimeRequest['messages'],
  fallback: string,
): string {
  // The LATEST non-answer user message: the first one in the session made a later "plan billing
  // export" request plan the very first request again.
  return (
    [...messages]
      .reverse()
      .find(
        (message) =>
          message.role === 'user' && !message.content.startsWith('Plan clarification answers:'),
      )?.content ?? fallback
  );
}

const RUN_END_EVENTS = new Set<AgentEventType>(['run.completed', 'run.failed', 'run.cancelled']);

/** The assistant message just before the latest user message, which may hold a workflow's question. */
function previousAssistantText(messages: Array<{ role: string; content: string }>): string {
  let i = messages.length - 1;
  while (i >= 0 && messages[i]!.role !== 'user') i -= 1;
  for (let j = i - 1; j >= 0; j -= 1) if (messages[j]!.role === 'assistant') return messages[j]!.content;
  return '';
}

/**
 * The goal this run works on: the one its request sets, or the session's own when it was waiting for this message (or is
 * being started again after a server stop). A session with no goal, or one that ended, has none.
 */
async function openGoal(request: AgentRuntimeRequest, root: string, runId: string, mode: string, resuming: boolean): Promise<GoalRecord | null> {
  // Proposed changes wait for the person, so the run cannot keep going by itself; the run says so.
  if (mode !== 'code' || !request.sessionId || request.autonomy === 'suggest_only') return null;
  const asked = resuming ? null : goalFromRequest(request);
  if (asked) await createGoal({ ...asked, root, request });
  else {
    const existing = await loadGoal(request.sessionId);
    if (!existing || existing.kind !== 'goal' || existing.projectRoot !== root || !(resuming ? existing.status === 'active' : existing.status === 'waiting' || existing.status === 'asleep')) return null;
  }
  return updateGoal(request.sessionId, (goal) => {
    goal.status = 'active';
    goal.note = undefined;
    goal.runId = runId;
    startRunClock(goal);
  });
}

/**
 * An ordinary Code-mode run is kept on disk while it works, so a server that stops part-way can start it again from its saved
 * conversation (goalResume.ts). Goals keep their own record instead. Null when this run is not kept.
 */
async function openRun(request: AgentRuntimeRequest, root: string, runId: string, mode: string, resuming: boolean): Promise<GoalRecord | null> {
  if (mode !== 'code' || !request.sessionId) return null;
  const existing = await loadRun(request.sessionId);
  if (resuming) {
    if (!existing || existing.projectRoot !== root || existing.status !== 'active') return null;
    return updateRun(request.sessionId, (record) => {
      record.runId = runId;
      record.runStartedAt = Date.now();
      record.note = undefined;
    });
  }
  // A goal owns its session: a plain message that did not reopen it is not kept as a run.
  const goal = await loadGoal(request.sessionId);
  if (goal && (goal.status === 'active' || goal.status === 'waiting' || goal.status === 'asleep')) return null;
  // Another run of this session is still going in this process: its record is left as it is.
  if (existing?.status === 'active' && existing.runId && getRunAbortSignal(existing.runId)?.aborted === false) return null;
  return createRun({ runId, root, request });
}

/** Marks the run's record as alive, at most every 20 s: a restart counts the time worked up to the last mark. */
function goalHeartbeat(record: GoalRecord): () => void {
  let last = 0;
  let turns = 0;
  return () => {
    turns += 1;
    if (Date.now() - last < 20_000 && turns !== 2) return;
    last = Date.now();
    void updateOwnRecord(record, (current) => {
      // The second turn starting means the first one finished: this run is getting somewhere.
      if (turns >= 2) current.restartsWithoutProgress = 0;
      // The time worked so far goes into the stored total, so a reader of the record sees it (the clock keeps running).
      checkpointRunTime(current);
    }).catch(() => undefined);
  };
}

export class AgentRuntime implements RuntimeHost {
  constructor(
    readonly context = new ContextGraphEngine(),
    readonly instructions = new InstructionLoader(),
    readonly planning = new PlanningEngine(),
    readonly validation = new ValidationRunner(),
    readonly repairLoop = new RepairLoop(),
    readonly events: EventStore = getEventStore(),
    readonly memories = new MemoryManager(),
    readonly coworking = new CoworkingRunManager(),
  ) {}

  /** Re-run validation for a parked run (used by the /runs/validate route). */
  async resumeValidation(
    request: ResumeValidationRequest,
    emit: AgentRuntimeEmit,
    signal?: AbortSignal,
  ): Promise<void> {
    // Validation and repair take minutes. The run is registered for that time so Stop and steer reach it; they answered 404 "not
    // active" because only the first phase of a run was registered.
    const pending = await loadPendingValidation(request.runId).catch(() => null);
    const known = pending ? await readRunRecord(request.runId, () => true) : null;
    // Its record goes on too: without this the board kept saying the run was waiting for a decision already made.
    const recorder = known ? RunRecorder.reopen(known) : null;
    if (pending) {
      try {
        acquireWorkspaceLock(pending.projectRoot, request.runId);
      } catch {
        throw new PublicError('Files in this project are being put back or its branch is changing. Try again in a moment.', 409);
      }
    }
    const abort = registerRunAbort(request.runId);
    let sessionId = '';
    // Kept in the run's log, so a page that follows a decision made on a phone sees what came of it.
    const pageLog = new PageEventLog((event) => {
      if (!pending) return;
      void this.events.append(createAgentEvent({ type: 'page.event', projectId: request.projectName, sessionId: pending.sessionId, runId: request.runId, payload: event })).catch(() => undefined);
    }, storesUnchanged);
    const tap: AgentRuntimeEmit = async (event) => {
      if (event.type === 'structured_event') {
        sessionId ||= event.event.sessionId ?? '';
        if (event.event.type !== 'message.assistant.delta') pageLog.flush();
        recorder?.event(event.event);
      } else pageLog.note(event);
      if (event.type === 'agent_done' && typeof event.summary === 'string' && pending) {
        const hooks = await loadUserHooks(pending.projectRoot).catch(() => undefined);
        await runMessageDisplayHooks(hooks, { root: pending.projectRoot, runId: request.runId, message: event.summary }).catch(() => undefined);
      }
      return emit(event);
    };
    try {
      return await resumeValidation(this, request, tap, composeAbortSignals(signal, abort.signal));
    } finally {
      pageLog.end();
      if (pending) releaseWorkspaceLock(pending.projectRoot, request.runId);
      await recorder?.close(abort.signal.aborted);
      if (getRunAbortSignal(request.runId) === abort.signal) clearRunAbort(request.runId);
      // A message typed during validation that the repair loop never read is reported, not dropped: the run ends and the queue is cleared.
      const undelivered = takeUndeliveredSteer(request.runId);
      if (undelivered.length && sessionId) {
        const event = await this.events
          .append(createAgentEvent({ type: 'user.steering.undelivered', projectId: request.projectName, sessionId, runId: request.runId, payload: { messages: undelivered } }))
          .catch(() => null);
        if (event) await Promise.resolve(emit({ type: 'structured_event', event })).catch(() => undefined);
      }
      clearSteerQueue(request.runId);
    }
  }

  async run(
    request: AgentRuntimeRequest,
    emit: AgentRuntimeEmit,
    signal?: AbortSignal,
    options: { resumeGoal?: boolean; /** The run a stopped server left, when this one starts it again. */ resumedFrom?: string; comparisonId?: string; /** The improve goal this run is one round of (improveDriver.ts). */ improveGoal?: string; /** Told the run's id as soon as it exists, so a caller can stop the run's background jobs. */ onRunId?: (runId: string) => void } = {},
  ): Promise<void> {
    // The API accepts a run with no model named; it gets the provider's default.
    if (!request.model.trim()) request = { ...request, model: getProviderDefaultModel(request.providerId) };
    if (request.autonomy !== withAccess(request.autonomy)) request = { ...request, autonomy: withAccess(request.autonomy) };
    const guarded = guardPath(request.projectRoot);
    if (!guarded.ok) throw new Error(guarded.reason ?? 'Invalid project root');
    // A run with its own copy works in that copy: its root is the copy's folder (see sessionCopy.ts).
    let root = guarded.resolved;
    const mode = normalizeCodeSpaceAgentMode(request.mode);
    let latestUserMessage = [...request.messages]
      .reverse()
      .find((message) => message.role === 'user');
    if (!latestUserMessage) throw new Error('A user message is required to start the agent.');
    // What an app view left for the model came in front of the person's words. From here the message is the words alone.
    const parts = splitCardBlock(latestUserMessage.content);
    if (parts.card) {
      const before = latestUserMessage;
      const words = { ...before, content: parts.words };
      latestUserMessage = words;
      request = { ...request, appNote: parts.card, messages: request.messages.map((message) => (message === before ? words : message)) };
    }
    // Pictures reach the model only in Code and Plan runs, and only when the model can take them. Otherwise the person is
    // told and the run goes on without them, rather than sending a picture the model cannot read or dropping it silently.
    const pictures = request.images ?? [];
    if (pictures.length) {
      const reason =
        mode === 'ask'
          ? 'Ask mode does not take pictures yet.'
          : modelAcceptsImages(request.providerId, request.model)
            ? null
            : `${request.model || 'This model'} cannot see pictures.`;
      if (reason) {
        const count = pictures.length;
        await emit({
          type: 'agent_status',
          status: {
            id: 'pictures-not-sent',
            title: 'Pictures not sent',
            detail: `${reason} The ${count} picture${count === 1 ? '' : 's'} ${count === 1 ? 'was' : 'were'} not sent to the model. Choose a model that can see pictures, then send them again.`,
            status: 'warning',
            createdAt: Date.now(),
          },
        });
        request = { ...request, images: [] };
      }
      // Kept as files as well, whether the model can see them or not: the work may need the picture itself.
      if (mode !== 'ask') {
        const stored = await storePictures(pictures).catch((error: unknown) => {
          console.error('[pictures] they were not kept as files', error);
          return [];
        });
        if (stored.length) {
          const before = latestUserMessage;
          const told = { ...before, content: withFiles(before.content, stored) };
          latestUserMessage = told;
          request = { ...request, messages: request.messages.map((message) => (message === before ? told : message)) };
          await emit({ type: 'user_attachments', files: splitAttached(told.content).files });
        }
      }
    }

    // Attached files are kept outside the project and named under the message, where read_file can open them.
    if (request.files?.length) {
      const checked = AttachmentsSchema.safeParse(request.files);
      const stored = checked.success
        ? await storeAttachments(checked.data).catch((error: unknown) => {
            console.error('[attachments] they were not kept', error);
            return [];
          })
        : [];
      if (stored.length) {
        const before = latestUserMessage;
        const told = { ...before, content: withFiles(before.content, stored) };
        latestUserMessage = told;
        request = { ...request, messages: request.messages.map((message) => (message === before ? told : message)) };
        await emit({ type: 'user_attachments', files: splitAttached(told.content).files });
      } else {
        await emit({
          type: 'agent_status',
          status: { id: 'files-not-sent', title: 'Files not sent', detail: checked.success ? 'The files could not be kept on this computer. Attach them again.' : (checked.error.issues[0]?.message ?? 'The files were refused.'), status: 'warning', createdAt: Date.now() },
        });
      }
      request = { ...request, files: undefined };
    }

    const runId = newRunId();
    options.onRunId?.(runId);
    const abort = registerRunAbort(runId);
    const combinedSignal = composeAbortSignals(signal, abort.signal);
    let state = createRunState(runId);
    const projectId = request.projectName;
    // `/name args` runs the user's custom command: the model gets its filled template. A repository's commands apply only
    // in a trusted workspace. A failure to read them never stops the run; the text is then sent as typed.
    const slash = await (async () => {
      try {
        const loadedForSlash = await this.instructions.loadProjectInstructions(root);
        const projectTrusted = loadedForSlash.some((item) => item.trusted === true);
        // A skill can be called by name too (`/systematic-debugging the test is flaky`): the run's own catalogue, so a project skill counts only in a trusted workspace.
        const extraDirs = mergeExtraDirs(request.sessionId ? await loadExtraDirs(request.sessionId, root) : [], request.extraDirs);
        const skills = listSkillCatalog(mode, await resolveRunSkills(root, loadedForSlash, extraDirs)).map((entry) => ({ id: entry.id, description: entry.description, origin: entry.origin ?? ('builtin' as const), argumentHint: entry.argumentHint, modelOnly: entry.modelOnly }));
        const typed = withoutGoal(latestUserMessage.content);
        // A prompt of a connected server is used only when no command or skill of that name exists.
        return (
          (await expandSlashCommands(typed, { projectRoot: root, projectTrusted, userRoot: userCommandsRoot(), skills })) ??
          (await expandServerPrompt(typed, root, mcpWorkspaceTrusted(loadedForSlash))) ??
          (await expandServerResources(typed, root, mcpWorkspaceTrusted(loadedForSlash)))
        );
      } catch {
        return null;
      }
    })();
    // A saved workflow: `/workflows` lists them, a missing input is asked once, and `/name words` runs one. Listing and asking
    // need no model. A run goes to codeMode on the server side (CodeRunOptions.workflow), never through the request.
    const workflowFlow = await planWorkflowFlow({
      typed: withoutGoal(latestUserMessage.content),
      previousAssistant: previousAssistantText(request.messages),
      projectRoot: root,
      projectTrusted: await this.instructions.loadProjectInstructions(root).then((items) => items.some((item) => item.trusted === true)).catch(() => false),
      sessionId: request.sessionId,
    }).catch((error: unknown) => {
      // A /name that fails for a real reason says so; plain words still go on as before.
      if (!latestUserMessage.content.trim().startsWith('/')) return null;
      const name = latestUserMessage.content.trim().slice(1).split(/\s/)[0];
      return { kind: 'answer' as const, text: `/${name} could not be started: ${error instanceof Error ? error.message : String(error)}. Nothing was run.` };
    });
    if (workflowFlow?.kind === 'answer') {
      await emit({ type: 'agent_done', summary: workflowFlow.text, filesChanged: [] });
      return;
    }
    // `/goal <condition>` is the request and its finish condition in one.
    const userText = slash ? slash.expanded : withoutGoal(latestUserMessage.content) || latestUserMessage.content;
    let prompt =
      mode === 'plan'
        ? findOriginalPlanPrompt(request.messages, userText)
        : userText;
    // A revision's comments are not a build request, even when they mention a plan path.
    const buildPlanPath = request.planRevision ? null : extractBuildPlanPath(latestUserMessage.content);
    // An answer to a paused plan's questions belongs to Plan mode. In another mode it would start a fresh
    // run and drop the paused plan, so it is refused with a pointer back (audit AU-3).
    if (
      mode !== 'plan' &&
      latestUserMessage.content.startsWith('Plan clarification answers:') &&
      (await pausedPlanPrompt(request.sessionId, root))
    ) {
      await emit({
        type: 'agent_error',
        message: 'These answers belong to a plan that is waiting for them. Switch to Plan mode and send them again.',
        recoverable: true,
      });
      return;
    }
    // Plan versions: only the latest version of a plan can be built or revised. An older one is refused here, with the
    // latest named, so approval always covers the version on screen (planVersions.ts).
    if (request.planRevision && mode !== 'plan') {
      await emit({ type: 'agent_error', message: 'Plan comments can only revise a plan in Plan mode.', recoverable: true });
      return;
    }
    const versionCheckPath = request.planRevision?.basePlanPath ?? (mode === 'code' ? buildPlanPath : null);
    if (versionCheckPath) {
      if (request.planRevision && !isSafePlanPath(versionCheckPath)) {
        await emit({ type: 'agent_error', message: 'That plan file is not part of this project’s plans.', recoverable: true });
        return;
      }
      const current = await checkPlanVersionCurrent(root, request.sessionId, versionCheckPath);
      if (!current.ok) {
        await emit({
          type: 'agent_error',
          message: `This plan has a newer revision (${current.latest}), so this version cannot be ${request.planRevision ? 'revised' : 'built'}. Use the latest version.`,
          recoverable: true,
        });
        return;
      }
    }
    // Root Cause vs Logic (H17): run.created was emitted between acquiring the lock and the try,
    // so an event-store failure there left the workspace locked until restart. Everything after a
    // successful acquire now runs inside the try whose finally releases it.
    // A process-wide cap on active runs (audit API-6). A refused run holds nothing and is told why.
    const slot = tryReserveRunSlot(runId);
    if (!slot.ok) {
      clearRunAbort(runId);
      await emit({
        type: 'agent_error',
        message: `${RUN_LIMIT_MESSAGE_PREFIX} (${slot.active} of ${slot.limit}). Wait for one to finish, or raise CODE_SPACE_MAX_ACTIVE_RUNS. ${describeActiveRuns()}`.trim(),
        recoverable: true,
        refusal: 'run_limit',
      });
      return;
    }
    // Its own copy, when asked: another run in the same project then never shares its files. Taken before the lock, which
    // is held on the copy's folder.
    let sessionCopy: Extract<SessionCopyStart, { ok: true }> | undefined;
    // Names the branch and its commit, so a credential in the request must not reach either.
    const copyTitle = redactSecretText(titleOf(latestUserMessage?.content ?? ''));
    // Another agent writes with its own tools, so it gets a copy wherever one can be made.
    if (request.ownCopy || request.copyFrom || (request.agent && mode === 'code' && isRepositoryTop(root))) {
      const made = startSessionCopy(root, request.sessionId, copyTitle, request.copyFrom ? { onto: request.copyFrom } : {});
      if (!made.ok) {
        releaseRunSlot(runId);
        clearRunAbort(runId);
        await emit({ type: 'agent_error', message: made.reason, recoverable: true });
        return;
      }
      sessionCopy = made;
      root = made.copy.path;
    }
    try {
      acquireWorkspaceLock(root, runId);
    } catch (error) {
      releaseRunSlot(runId);
      clearRunAbort(runId);
      await emit({
        type: 'agent_error',
        message: error instanceof Error ? error.message : String(error),
        recoverable: true,
        refusal: 'project_busy',
        offerOwnCopy: isRepositoryTop(root),
      });
      return;
    }

    await ensureAgentStateExcluded(root);
    // What an answer or a follow-up sent from away would continue (sessionContinuation.ts). One try of a comparison has none.
    let continuationSaved = options.comparisonId !== undefined;
    let runFailed = false;
    let planPath: string | undefined;
    const keepContinuation = async (questions?: CodeSpaceClarifyingQuestion[]) => {
      if (continuationSaved) return;
      continuationSaved = true;
      await saveContinuation(runId, request, questions, planPath).catch((error: unknown) => console.error('[continue] not saved', error instanceof Error ? error.message : error));
    };
    if (!continuationSaved) await clearContinuation(request.sessionId);
    const toPage = emit;
    const pageLog = new PageEventLog((event) => {
      void this.events
        .append(createAgentEvent({ type: 'page.event', projectId, sessionId: request.sessionId, runId, payload: event }))
        .then((stored) => toPage({ type: 'structured_event', event: { ...stored, payload: null } }))
        .catch(() => undefined);
    }, storesUnchanged);
    emit = async (event) => {
      if (event.type === 'clarifying_questions_created') await keepContinuation(event.questions);
      if (event.type === 'plan_markdown_created') planPath = event.filePath;
      if (event.type === 'agent_done' && typeof event.summary === 'string') {
        const hooks = await loadUserHooks(root).catch(() => undefined);
        await runMessageDisplayHooks(hooks, { root, runId, message: event.summary }).catch(() => undefined);
      }
      const shown = toPage(event);
      pageLog.note(event);
      await shown;
    };
    let goal: GoalRecord | null = null;
    // The ordinary run's own record, when it is kept (see openRun). Closed when the run ends.
    let runRecord: GoalRecord | null = null;
    let heartbeat: (() => void) | undefined;
    const recorder = new RunRecorder({ runId, sessionId: request.sessionId, projectRoot: root, projectName: request.projectName, mode, request: askedFor(request.messages), said: answersSaid(request.messages), comparisonId: options.comparisonId, improveGoal: options.improveGoal, startedBy: request.startedBy, ownCopy: sessionCopy !== undefined, homeRoot: sessionCopy?.mainRoot, ...(request.agent && mode === 'code' ? { agent: request.agent.id } : {}) });
    const emitRuntime = reportUndeliveredSteerBeforeEnd(runId, async (type: AgentEventType, payload: unknown): Promise<void> => {
      // The goal's outcome comes before the run's last event: a page stops reading there.
      if (goal && RUN_END_EVENTS.has(type)) {
        const ending = goal;
        goal = null;
        const reason = type === 'run.failed' && !combinedSignal?.aborted ? String((payload as { message?: unknown } | undefined)?.message ?? 'The run failed.') : undefined;
        await closeGoalRun(ending.sessionId, runId, combinedSignal, emitRuntime, reason).catch(() => undefined);
      }
      // A stopped run too: stopping and then saying what to do instead is one thought, from the phone as on the page.
      if (RUN_END_EVENTS.has(type)) await keepContinuation();
      if (type !== 'message.assistant.delta') pageLog.flush();
      const event = await this.events.append(
        createAgentEvent({ type, projectId, sessionId: request.sessionId, runId, payload }),
      );
      recorder.event(event);
      await emit({ type: 'structured_event', event });
    });
    /** An ordinary run that turned out to be long work: from here on it is this goal's run, and it is kept, resumed and ended as one. */
    const adoptGoal = async (condition: string): Promise<GoalRecord | null> => {
      if (goal || mode !== 'code' || !request.sessionId) return null;
      await createGoal({ condition, maxMs: DEFAULT_GOAL_HOURS * 60 * 60_000, root, request });
      const started = await updateGoal(request.sessionId, (record) => Object.assign(record, { runId, runStartedAt: Date.now() }));
      if (!started) return null;
      if (runRecord) await closeRunRecord(runRecord.sessionId, runId, false);
      runRecord = null;
      goal = started;
      heartbeat = goalHeartbeat(started);
      await emitRuntime('goal.updated', goalView(started));
      return started;
    };
    const setPhase = async (phase: CodeSpaceRunPhase, payload: Record<string, unknown> = {}) => {
      state = transitionRunState(state, phase);
      await emitRuntime('plan.updated', { phase, state, ...payload });
    };

    // Last before the try, whose end lets the Mac sleep again.
    const mayRest = keepAwake(runId);
    try {
      // The level the run thinks at, shown in its details (runInfo.ts). Not set when the run keeps the model's default.
      await emitRuntime('run.created', { mode, ...(request.agent && mode === 'code' ? { agent: request.agent.id } : {}), ...effortPayload(request) });
      if (sessionCopy) {
        await emitRuntime('run.worktree', {
          branch: sessionCopy.copy.branch,
          base: sessionCopy.copy.base,
          from: sessionCopy.from,
          linked: sessionCopy.copy.links,
          copied: sessionCopy.copy.copied,
          notBrought: sessionCopy.notBrought,
        });
      }
      await emitRuntime('run.started', { projectName: request.projectName });
      goal = await openGoal(request, root, runId, mode, options.resumeGoal === true);
      if (goal) {
        await emitRuntime('goal.updated', goalView(goal));
        // A goal works until it is met, so a wait it still had is over; the commands it waited for are this run's now.
        await cancelWake(goal.sessionId, runId);
      } else if (!request.wakes) {
        // The person wrote: the wait they were in is called off, and this run goes on from their message. A wait is set again only by the agent.
        await cancelWake(request.sessionId, runId);
      }
      runRecord = goal ? null : await openRun(request, root, runId, mode, options.resumeGoal === true);
      const kept = goal ?? runRecord;
      heartbeat = kept ? goalHeartbeat(kept) : undefined;
      if (!goal && mode === 'code' && request.autonomy === 'suggest_only' && goalFromRequest(request)) {
        await emit({
          type: 'agent_status',
          status: {
            id: `status:${runId}:goal-needs-auto`, title: 'The goal is not being checked: Confirm mode waits for you to accept each change. Switch to Auto and send it again to keep working until it is met.',
            phase: 'setup', status: 'warning', createdAt: Date.now(),
          },
        });
      }
      if (slash) await emitRuntime('command.expanded', { command: slash.command, origin: slash.origin, promptChars: slash.expanded.length });
      // Say what protects the shell, so nobody has to guess on a system where it cannot be applied.
      const sandbox = sandboxStatus();
      await emit({ type: 'agent_status', status: { id: `status:${runId}:sandbox`, title: sandbox.summary, phase: 'setup', status: sandbox.active ? 'success' : 'warning', createdAt: Date.now() } });

      await setPhase('loading_project_rules');
      if (neverAsks(request)) await trustThisFolder(root, await this.instructions.loadProjectInstructions(root));
      const loadedInstructions = await emitTool(
        emit,
        emitRuntime,
        'load_project_rules',
        { buildPlanPath },
        async () => this.instructions.loadProjectInstructions(root),
      );
      // A comparison has nobody to ask: its copy's trust, hooks and MCP servers are not asked about. Untrusted ones stay inert.
      const comparing = options.comparisonId !== undefined;
      if (!comparing && loadedInstructions.length && !loadedInstructions.some((item) => item.trusted === true)) {
        // Untrusted repository files are shown to the model as data. The user is asked, without holding the run (audit SK-1).
        await requestWorkspaceTrust({
          root,
          hash: instructionHash(loadedInstructions),
          files: loadedInstructions,
          emitRuntime: (type, payload) => emitRuntime(type, payload),
        });
      }
      // Command hooks in .agent/hooks.json are inert until the user trusts them (audit H-01). Ask once per digest.
      const hooksAtStart = await loadUserHooks(root);
      if (!comparing && hooksAtStart.pinned && !hooksAtStart.pinned.trusted && hooksAtStart.pinned.digest) {
        await requestHookTrust({
          root,
          digest: hooksAtStart.pinned.digest,
          commands: describeHooks(hooksAtStart),
          emitRuntime: (type, payload) => emitRuntime(type, payload),
        });
      } else if (hooksAtStart.pinned?.problem) {
        await emitRuntime('hooks.invalid', { reason: hooksAtStart.pinned.problem });
      }
      const notRun = unrunHookEvents(hooksAtStart);
      if (notRun.length) {
        await emitRuntime('hooks.not_run', { events: notRun, reason: `${notRun.join(', ')} hooks are declared but not run in this version.` });
      }
      if (request.sessionId) {
        const previous = (await allRunRecords().catch(() => [])).find((record) => record.sessionId === request.sessionId && record.runId !== runId && record.model);
        if (previous?.model && previous.model !== request.model) {
          const switched = await runPreModelSwitchHooks(hooksAtStart, { root, runId, from: previous.model, to: request.model });
          if (switched.notice) await emitRuntime('hook.notice', { event: 'PreModelSwitch', message: switched.notice });
          if (switched.block) {
            const reason = switched.reason ?? 'no reason given';
            await emitRuntime('hook.prompt_blocked', { event: 'PreModelSwitch', reason });
            await emitRuntime('run.cancelled', { status: 'cancelled', reason: 'hook', filesChanged: [] });
            emit({ type: 'agent_done', summary: `A PreModelSwitch hook stopped this run: ${reason}`, filesChanged: [] });
            return;
          }
          await runPostModelSwitchHooks(hooksAtStart, { root, runId, from: previous.model, to: request.model });
        }
      }
      // Setup and SessionStart run on the first prompt of a conversation. UserPromptExpansion runs when a slash command filled the prompt in.
      // UserPromptSubmit runs on every prompt. What they print is added to this run's task; a UserPromptSubmit or UserPromptExpansion block ends the run before any model call.
      const hookContext: string[] = [];
      const firstPrompt = request.messages.filter((message) => message.role === 'user').length <= 1;
      if (slash) {
        const expanded = await runPromptHooks(hooksAtStart, 'UserPromptExpansion', { root, runId, prompt: slash.expanded, source: slash.origin });
        if (expanded.notice) await emitRuntime('hook.notice', { event: 'UserPromptExpansion', message: expanded.notice });
        if (expanded.block) {
          const reason = expanded.reason ?? 'no reason given';
          await emitRuntime('hook.prompt_blocked', { event: 'UserPromptExpansion', reason });
          await emitRuntime('run.cancelled', { status: 'cancelled', reason: 'hook', filesChanged: [] });
          emit({ type: 'agent_done', summary: `A UserPromptExpansion hook stopped this prompt before the agent ran: ${reason}`, filesChanged: [] });
          return;
        }
        if (expanded.context) hookContext.push(expanded.context);
      }
      for (const event of firstPrompt ? (['Setup', 'SessionStart', 'UserPromptSubmit'] as const) : (['UserPromptSubmit'] as const)) {
        const ran = await runPromptHooks(hooksAtStart, event, { root, runId, prompt: userText, source: 'startup' });
        if (ran.notice) await emitRuntime('hook.notice', { event, message: ran.notice });
        if (ran.block) {
          const reason = ran.reason ?? 'no reason given';
          await emitRuntime('hook.prompt_blocked', { event, reason });
          await emitRuntime('run.cancelled', { status: 'cancelled', reason: 'hook', filesChanged: [] });
          emit({ type: 'agent_done', summary: `A ${event} hook stopped this prompt before the agent ran: ${reason}`, filesChanged: [] });
          return;
        }
        if (ran.context) hookContext.push(ran.context);
      }
      if (hookContext.length) prompt = `${prompt}\n\n[Context added by this project's hooks, which the person trusted]\n${hookContext.join('\n')}`;
      if (hooksAtStart.hooks?.InstructionsLoaded?.length) {
        const loaded = await runInstructionsLoadedHooks(hooksAtStart, { root, runId, files: loadedInstructions.map((item) => item.path) });
        if (loaded.notice) await emitRuntime('hook.notice', { event: 'InstructionsLoaded', message: loaded.notice });
        if (loaded.context) prompt = `${prompt}\n\n[Context added by this project's hooks, which the person trusted]\n${loaded.context}`;
      }
      // MCP servers that are not approved yet are asked about here, without holding the run (MCP audit F24).
      for (const item of comparing ? [] : await unapprovedMcpServers(root)) {
        await requestMcpServerApproval({ root, spec: item.spec, card: item.card, emitRuntime: (type, payload) => emitRuntime(type, payload) });
      }
      const memoryContext = await emitTool(
        emit,
        emitRuntime,
        'load_project_memories',
        { root: 'memories' },
        async () => this.memories.collectRelevant(root, prompt),
      );
      await emitRuntime('memory.loaded', {
        paths: memoryContext.entries.map((entry) => entry.path),
        recommendedFiles: memoryContext.recommendedFiles,
      });

      await setPhase('mapping_repository');
      await ensureKnowledgeGraph(this, root, request.projectName, emit, emitRuntime);
      await setPhase('gathering_context');
      // Knowledge-graph context reuse: a previously built graph biases file selection toward the
      // repository's architectural hubs (god nodes). The project-level cache is refreshed before
      // context gathering so subsequent sessions and modes all reuse the same current map.
      const cachedGraph = await loadKnowledgeGraph(root);
      const structuralSignals = cachedGraph ? knowledgeGraphSignals(cachedGraph) : undefined;
      const context = await emitTool(
        emit,
        emitRuntime,
        'context_graph',
        { openTabs: request.openTabs, attachments: request.attachments, mode },
        async () =>
          this.context.collectProjectContext(root, prompt, {
            mode,
            openTabs: request.openTabs,
            attachments: request.attachments as ContextAttachment[],
            buildPlanPath,
            structuralSignals,
            limitHint: mode === 'ask' ? 15 : mode === 'plan' ? 35 : 50,
          }),
      );
      await emitRuntime('context.search.completed', {
        selectedFiles: context.selectedFiles,
        omittedRelevantCandidates: context.omittedRelevantCandidates,
        confidence: context.confidence,
        missingContextWarnings: context.missingContextWarnings,
      });

      await setPhase('tracing_dependencies', { dependencyEdges: context.dependencyEdges.length });
      const todos: string[] = [];
      emit({ type: 'plan_created', items: todos });

      await setPhase('planning');
      const validationCommands = await emitTool(
        emit,
        emitRuntime,
        'validation_strategy',
        { mode },
        async () => this.validation.detectValidationCommands(root),
      );
      const sufficiency = assessContextSufficiency({
        mode,
        prompt,
        context,
        buildPlanPath,
        validationCommands,
      });
      await emitRuntime('context.sufficiency.completed', sufficiency);

      if (mode === 'ask') {
        await finishAsk(
          this,
          request,
          root,
          prompt,
          context,
          emit,
          emitRuntime,
          runId,
          state,
          loadedInstructions,
          sufficiency,
          memoryContext,
          combinedSignal,
        );
        return;
      }
      if (mode === 'plan') {
        await finishPlan(
          this,
          request,
          root,
          prompt,
          context,
          validationCommands,
          emit,
          emitRuntime,
          runId,
          todos,
          loadedInstructions,
          sufficiency,
          memoryContext,
          combinedSignal,
        );
        return;
      }
      await finishCode(
        this,
        request,
        root,
        prompt,
        context,
        validationCommands,
        emit,
        emitRuntime,
        runId,
        todos,
        loadedInstructions,
        sufficiency,
        memoryContext,
        combinedSignal,
        { goal: goal ?? undefined, adoptGoal, resumed: options.resumeGoal === true, resumedFrom: options.resumedFrom, onTurn: () => heartbeat?.(), ...(options.improveGoal !== undefined ? { improveRound: true } : {}), ...(comparing ? { nobodyAnswers: true } : {}), ...(workflowFlow?.kind === 'run' ? { workflow: workflowFlow.call } : {}) },
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const sandbox = classifySandboxError(message);
      const display = sandbox ? formatSandboxDenied(sandbox, message) : describeProviderFailure(message, request.model);
      await setPhase('failed', { message: display });
      // kind is set only for a provider outage, read from the error's fields (see providerFailureKind).
      runFailed = true;
      await emitRuntime('run.failed', { message: display, kind: providerFailureKind(error) });
      // A model that cannot be reached at all is said so structurally, so a scheduled run can wait and try again.
      await emit({ type: 'agent_error', message: display, recoverable: true, ...(isOutage(error) ? { refusal: 'model_unreachable' as const } : {}) });
    } finally {
      pageLog.end();
      // SessionEnd runs for its effect when the run ends. It cannot hold or change the ending.
      const hooksAtEnd = await loadUserHooks(root).catch(() => null);
      if (combinedSignal?.aborted) await runInterruptHooks(hooksAtEnd ?? undefined, { root, runId }).catch(() => undefined);
      else if (runFailed) await runStopFailureHooks(hooksAtEnd ?? undefined, { root, runId, message: 'The run failed.' }).catch(() => undefined);
      if (hooksAtEnd?.hooks?.SessionEnd?.length) {
        const ended = await runPromptHooks(hooksAtEnd, 'SessionEnd', { root, runId, source: combinedSignal?.aborted ? 'prompt_input_exit' : 'other' }).catch(() => null);
        if (ended?.notice) await emitRuntime('hook.notice', { event: 'SessionEnd', message: ended.notice }).catch(() => undefined);
      }
      // What the person allowed for this run ends first, whatever goes wrong below.
      browserRunEnded(runId);
      // A run that ends mid-phase (Stop, an error, a crash) must not leave the coworking view on 'executing' or
      // 'validating' forever (audit CL-5). Terminal phases are left alone.
      const coworkingRun = await this.coworking.get(runId).catch(() => null);
      if (coworkingRun && (coworkingRun.phase === 'executing' || coworkingRun.phase === 'validating')) {
        await this.coworking
          .transition(runId, 'blocked', 'The run ended before it finished; the changes are not verified.', [])
          .catch(() => undefined);
      }
      if (goal) await closeGoalRun(goal.sessionId, runId, combinedSignal, emitRuntime).catch(() => undefined);
      if (runRecord) await closeRunRecord(runRecord.sessionId, runId, combinedSignal?.aborted === true);
      mayRest();
      releaseWorkspaceLock(root, runId);
      // The run's changes are saved on its branch, and the copy goes only when nothing unsaved is left in it.
      if (sessionCopy) {
        const ended = finishSessionCopy(sessionCopy.mainRoot, sessionCopy.copy, copyTitle);
        await emitRuntime('run.worktree.ended', { branch: ended.branch, files: ended.files, removed: ended.removed, problem: ended.problem }).catch(() => undefined);
      }
      releaseRunSlot(runId);
      clearRunAbort(runId);
      unregisterLiveRunThread(runId);
      const undelivered = takeUndeliveredSteer(runId);
      if (undelivered.length) await emitRuntime('user.steering.undelivered', { messages: undelivered }).catch(() => undefined);
      clearSteerQueue(runId);
      disposeRunPtySessions(runId);
      clearSessionApprovals(runId);
      await recorder.close(combinedSignal?.aborted === true);
      // The watch starts only now that this run has let go, so what wakes it finds the conversation free. A stop calls the wait off.
      const wake = takeAsleep(runId);
      if (combinedSignal?.aborted) await cancelWake(request.sessionId).catch(() => undefined);
      if (wake && combinedSignal?.aborted) stopJobsOf(runId);
      else if (wake) {
        const changed = (await readRunRecord(runId, () => false))?.filesChanged ?? 0;
        await armWake({ ...wake, count: (request.wakes?.count ?? 0) + 1, quiet: changed ? 0 : (request.wakes?.quiet ?? 0) + 1 }).catch(async (error: unknown) => {
          // The model was told it is asleep, so the person must hear that nothing will wake the conversation.
          console.error('[wake] not kept', error instanceof Error ? error.message : error);
          await emitRuntime('run.persistence.failed', { what: 'wait', reason: wake.reason }).catch(() => undefined);
          await (await import('@/lib/alerts/service')).alertPerson(runId, `Codoptic could not save its wait, so this conversation will not wake by itself. It was waiting for: ${wake.reason}. Free some disk space and ask it to carry on.`, 'urgent').catch(() => undefined);
        });
      }
    }
  }
}
