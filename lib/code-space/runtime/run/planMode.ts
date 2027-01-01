import { skillHint } from '../skills';
import { appNoteOf } from '../appNote';
import { loadSessionConversation, saveSessionConversation } from './sessionConversation';
import { runEffortFor } from '../runEffort';
import { type ContextGraphResult } from '../contextGraphEngine';
import { instructionPaths } from '../instructionLoader';
import { resolveRunSkills } from '../skillLoader';
import { mergeExtraDirs } from '../extraDirs';
import { loadExtraDirs } from '../sessionExtraDirs';
import { type TerminalCommand } from '../terminalPolicy';
import { type AgentEventType } from '../events';
import { type LoadedInstruction } from '../instructionLoader';
import { type ContextSufficiencyReport } from '../workflowPolicy';
import { formatMemoryContext, type MemoryContext } from '../memoryManager';
import { ToolExecutor, type CodeAgentContext, type LedgerEntry } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { TodoBoard } from '../todoBoard';
import { loadUserHooks } from '../userHooks';
import { ToolBudget } from '../toolBudget';
import { type ProviderSession } from '@/lib/agent/providers';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { CodeAgentLoop, type CodeAgentLoopOptions } from '../codeAgentLoop';
import {
  PLAN_MODE_TOOL_SPECS,
  buildPlanSystemPrompt,
  buildPlanSeedMessage,
  buildPlanFinalizationDirective,
} from '../planAgentLoop';
import { formatConstitution } from '../contextAssembler';
import { discardPausedPlanThread, pausedPlanPrompt, readPausedPlanThread, savePausedPlanThread } from '../planThreadStore';
import {
  buildPlanRevisionDirective,
  describePlanChanges,
  diffPlanMarkdown,
  readPlanVersions,
  readRevisionThread,
  recordPlanVersion,
  saveRevisionThread,
  type PlanVersion,
} from '../planVersions';
import { buildPlanFinalResponse } from '../responsePolicy';
import { AgentRuntimeEmit, AgentRuntimeRequest } from './schemas';
import { emitTool, finishCancelled, missionFor, resolveProviderCredentials, streamAnswer } from './shared';
import type { RuntimeHost } from './host';
import { createRunSpendMeter } from '../spendMeter';
import { registerLiveRunThread } from '../liveRunThreads';
import { providerNotSetUpAnswer } from '@/lib/health/providers';

export async function finishPlan(
  host: RuntimeHost,
  request: AgentRuntimeRequest,
  root: string,
  prompt: string,
  context: ContextGraphResult,
  validationCommands: TerminalCommand[],
  emit: AgentRuntimeEmit,
  emitRuntime: (type: AgentEventType, payload: unknown) => Promise<void>,
  runId: string,
  todos: string[],
  loadedInstructions: LoadedInstruction[],
  sufficiency: ContextSufficiencyReport,
  memoryContext: MemoryContext,
  signal?: AbortSignal,
) {
  const credentials = await resolveProviderCredentials(root, request);
  if (!credentials.apiKey && request.providerId !== 'local') {
    const answer = providerNotSetUpAnswer(request.providerId, 'Plan mode cannot research the repository and author a grounded plan');
    await streamAnswer(answer, emit, emitRuntime);
    await emitRuntime('run.completed', {
      status: 'needs_review',
      phase: 'needs_review',
      filesChanged: [],
    });
    emit({ type: 'agent_done', summary: answer, filesChanged: [] });
    return;
  }

  // A revision (the person sent this plan back with comments) is its own request. Its message is the comments, never an answer
  // to questions, and it takes the task from the version it revises.
  const revision = request.planRevision;
  if (revision) {
    const revised = (await readPlanVersions(root, request.sessionId)).find((item) => item.filePath === revision.basePlanPath);
    // A plan from before versions were recorded has no task on file: the session's first request is the task then.
    const firstRequest = request.messages.find((message) => message.role === 'user')?.content;
    prompt = revised?.task ?? firstRequest ?? prompt;
  }

  // Answers belong to the questions just asked only when they are the user's latest message. Searching
  // the whole history made every later plan look "already clarified" and consume the paused thread.
  const latestUser = [...request.messages].reverse().find((message) => message.role === 'user');
  // Same prefix test as the runtime's routing: a message that only mentions the phrase is not an answer (AU-4).
  let clarificationAnswers = latestUser?.content.startsWith('Plan clarification answers:') ? latestUser.content : undefined;
  // An answer typed in the message box instead of the question panel is still the answer: when this
  // session has a plan paused on questions and the latest message follows that plan's request, resume
  // it rather than planning the typed answer as a new request (ask-user audit D2).
  if (!clarificationAnswers && latestUser && request.sessionId && !revision) {
    const asked = await pausedPlanPrompt(request.sessionId, root);
    // Only the message straight after the paused request is its answer; a later one is a new request.
    const users = request.messages.filter((message) => message.role === 'user');
    if (asked && asked !== latestUser.content && users.at(-2)?.content === asked) {
      clarificationAnswers = `Plan clarification answers:\n\n${latestUser.content}`;
      prompt = asked;
    }
  }


  const extraDirs = mergeExtraDirs(request.sessionId ? await loadExtraDirs(request.sessionId, root) : [], request.extraDirs);
  const diskSkills = await resolveRunSkills(root, loadedInstructions, extraDirs);
  const ctx: CodeAgentContext = {
    diskSkills,
    liveSkills: true,
    root,
    extraDirs,
    runId,
    projectId: request.projectName,
    sessionId: request.sessionId,
    autonomy: request.autonomy,
    emit,
    emitRuntime,
    ledger: new Map<string, LedgerEntry>(),
    proposedFiles: new Set<string>(),
    proposedLedger: new Map(),
    editFailures: new Map(),
    readFiles: new Set(context.files.map((file) => file.path)),
    artifacts: new Map(),
    checkpoints: [],
    registry: createDefaultToolRegistry(),
    permission: new PermissionManager(),
    terminal: new TerminalRunner(),
    signal,
    todoBoard: new TodoBoard(runId),
    permissionMode: 'plan',
    spendMeter: createRunSpendMeter(request.providerId),
    userHooks: await loadUserHooks(root),
  };

  const budget = new ToolBudget(request.maxToolCalls);
  const session: ProviderSession = {
    id: request.providerId,
    model: request.model,
    endpoint: credentials.endpoint,
    apiKey: credentials.apiKey || 'local',
    temperature: request.providerId === 'local' ? request.localTemperature : undefined,
    contextWindow: request.localContextWindow,
    thinking: request.thinking,
  };
  Object.assign(ctx, runEffortFor(request));
  const loopOptions: CodeAgentLoopOptions = {
    session,
    budget,
    signal,
    spend: ctx.spendMeter,
    tools: PLAN_MODE_TOOL_SPECS,
    constitution: formatConstitution(loadedInstructions),
    task: prompt,
    mission: missionFor(request, root),
  };

  const loop = new CodeAgentLoop(new ToolExecutor(ctx.registry, ctx.permission));
  // Side questions read this planning conversation while it runs (liveRunThreads.ts).
  registerLiveRunThread({
    runId,
    sessionId: request.sessionId,
    root,
    providerId: request.providerId,
    model: request.model,
    apiKey: request.apiKey,
    endpoint: request.endpoint,
    exportThread: () => loop.exportThread(),
  });
  // Records a plan file as a version (a revision also says what it changed) and keeps the thread that wrote it.
  const recordVersion = async (filePath: string, content: string): Promise<PlanVersion> => {
    const previous = revision ? await readPlanFile(root, revision.basePlanPath) : '';
    const version: PlanVersion = {
      filePath,
      createdAt: Date.now(),
      task: prompt.slice(0, 2_000),
      ...(revision
        ? {
            parentFilePath: revision.basePlanPath,
            comments: revision.comments,
            ...(revision.stepTitle ? { stepTitle: revision.stepTitle } : {}),
            changes: diffPlanMarkdown(previous, content),
          }
        : {}),
    };
    await recordPlanVersion(root, request.sessionId, version).catch((error: unknown) =>
      emitRuntime('run.persistence.failed', { what: 'plan version', reason: error instanceof Error ? error.message : String(error) }).catch(() => undefined),
    );
    await saveRevisionThread(root, request.sessionId, { filePath, messages: loop.exportThread() }).catch((error: unknown) =>
      emitRuntime('run.persistence.failed', { what: 'plan revision thread', reason: error instanceof Error ? error.message : String(error) }).catch(() => undefined),
    );
    return version;
  };
  // A revision resumes the thread that wrote this version, so the research already done is kept (planVersions.ts).
  const revisionThread = revision ? await readRevisionThread(root, request.sessionId, revision.basePlanPath) : null;
  const revisionDirective = revision
    ? buildPlanRevisionDirective({
        basePlan: await readPlanFile(root, revision.basePlanPath),
        comments: revision.comments,
        stepTitle: revision.stepTitle,
      })
    : null;
  const conversation = await loadSessionConversation(request, root);
  // Resume the thread that asked the questions when the user is answering them (H10).
  const paused = clarificationAnswers
    ? await readPausedPlanThread(request.sessionId, prompt, root)
    : null;
  if (revisionThread && revisionDirective) {
    loop.importThread(revisionThread);
    await emitRuntime('plan.updated', {
      phase: 'resumed_for_revision',
      restoredMessages: revisionThread.length,
      basePlanPath: revision?.basePlanPath,
    });
    await loop.continueWith(revisionDirective, ctx, loopOptions);
  } else if (paused) {
    loop.importThread(paused.messages);
    // Answers to the plan's questions go on the paused thread, which already holds the earlier prompt: its pictures stay there.
    if (request.images?.length) {
      await emitRuntime('plan.updated', { phase: 'pictures_not_sent', note: 'Pictures are not sent with answers to plan questions. Send them with a new plan request.' });
    }
    await emitRuntime('plan.updated', {
      phase: 'resumed_after_clarification',
      restoredMessages: paused.messages.length,
    });
    await loop.continueWith(
      `${clarificationAnswers}\n\nThese are the user's answers to your questions. Continue from your earlier research on this same thread; read more only if an answer changes scope. Then call write_plan_artifact.`,
      ctx,
      loopOptions,
    );
  } else {
    if (clarificationAnswers) {
      // Resume without the earlier research is allowed, but never silently: the questions may differ.
      await emitRuntime('plan.updated', {
        phase: 'resumed_without_thread',
        note: 'The paused planning thread was not found or had expired, so planning restarted with your answers.',
      });
    }
    if (revisionDirective) {
      await emitRuntime('plan.updated', {
        phase: 'revision_without_thread',
        note: 'The research behind this plan version is no longer saved, so the revision re-reads the evidence.',
      });
    }
    if (conversation.prior && !clarificationAnswers && !revisionDirective) {
      // The session's earlier conversation comes first, as in code mode: a follow-up sees what was asked and answered before it.
      loop.importThread(conversation.prior.messages);
      loop.replaceSystemPrompt(buildPlanSystemPrompt(request.projectName, instructionPaths(loadedInstructions), diskSkills));
      // The current memory replaces the copy the conversation kept, as in code mode; the new message comes after it.
      loop.setMemoryBlock(formatMemoryContext(memoryContext));
      loop.appendUserMessage(prompt + skillHint(prompt, diskSkills) + appNoteOf(request));
      loop.attachUserImages(request.images ?? []);
      await loop.run(ctx, loopOptions);
    } else {
      loop.seed(
        buildPlanSystemPrompt(
          request.projectName,
          instructionPaths(loadedInstructions),
          diskSkills,
        ),
        await buildPlanSeedMessage(
          root,
          prompt,
          context,
          validationCommands.map((command) => ({
            command: command.command,
            args: command.args,
            reason: command.reason,
          })),
          sufficiency,
          revisionDirective ?? clarificationAnswers,
          request.model,
          memoryContext,
        ) + skillHint(prompt, diskSkills) + appNoteOf(request),
      );
      loop.attachUserImages(request.images ?? []);
      await loop.run(ctx, loopOptions);
    }
  }

  // Keep the agent working until it asks clarifying questions or authors the plan. We never let
  // the loop quit early: it recalls more evidence when the gate wants it and is forced to finalize
  // via write_plan_artifact (models otherwise tend to answer in prose and stop).
  const MAX_PLAN_ESCALATIONS = 4;
  for (let attempt = 0; attempt < MAX_PLAN_ESCALATIONS; attempt += 1) {
    if (ctx.planClarification || ctx.planArtifactRequest) break;
    if (loopOptions.budget.turnsExhausted()) break;
    await loop.continueWith(buildPlanFinalizationDirective(sufficiency), ctx, loopOptions);
  }

  if (signal?.aborted) {
    await finishCancelled(ctx, emit, emitRuntime);
    return;
  }

  // A revision is a different thread (the one that wrote that version), so it does not replace the session's conversation.
  if (!revision) {
    await saveSessionConversation(request, root, conversation, loop.exportThread()).catch((error: unknown) =>
      emitRuntime('run.persistence.failed', { what: 'session thread', reason: error instanceof Error ? error.message : String(error) }).catch(() => undefined),
    );
  }
  // The resumed plan has its artifact, so its paused thread is no longer needed (audit AU-6).
  if (paused && ctx.planArtifactRequest) await discardPausedPlanThread(request.sessionId, root).catch(() => undefined);

  if (ctx.planClarification && !ctx.planArtifactRequest) {
    await savePausedPlanThread({
      sessionId: request.sessionId,
      prompt,
      messages: loop.exportThread(),
      savedAt: Date.now(),
      root,
    }).catch((error: unknown) =>
      // The answer below says the plan will resume; without the saved thread it cannot (audit CL-3).
      emitRuntime('run.persistence.failed', {
        what: 'paused plan',
        reason: error instanceof Error ? error.message : String(error),
      }).catch(() => undefined),
    );
    await emit({ type: 'clarifying_questions_created', questions: ctx.planClarification.questions });
    await emitRuntime('plan.updated', { phase: 'awaiting_clarification' });
    const answer = `I need a few details before finalizing the plan for ${request.projectName}. Answer the clarifying questions and I will ground the plan in your intent.`;
    await streamAnswer(answer, emit, emitRuntime);
    await emitRuntime('run.completed', {
      status: 'awaiting_review',
      phase: 'awaiting_clarification',
      filesChanged: [],
    });
    emit({ type: 'agent_done', summary: answer, filesChanged: [] });
    return;
  }

  if (ctx.planArtifactRequest) {
    const artifact = await emitTool(
      emit,
      emitRuntime,
      'write_plan_artifact',
      { inspectedFiles: ctx.planArtifactRequest.inspectedFiles },
      async () =>
        host.planning.writePlanContent(
          root,
          request.sessionId,
          ctx.planArtifactRequest!.planMarkdown,
        ),
    );
    emit({ type: 'plan_markdown_created', filePath: artifact.filePath, content: artifact.content });
    const version = await recordVersion(artifact.filePath, artifact.content);
    todos.forEach((_, index) =>
      emit({ type: 'todo_updated', todoId: `todo:${runId}:${index}`, done: true }),
    );
    const answer = [
      buildPlanFinalResponse({
        projectName: request.projectName,
        planPath: artifact.filePath,
        planContent: artifact.content,
        inspectedFiles: context.files.map((file) => ({ path: file.path, summary: file.summary })),
        validationCommands: validationCommands.map((command) => ({
          command: [command.command, ...command.args].join(' '),
          reason: command.reason,
        })),
      }),
      ...(revision ? [`What changed: ${describePlanChanges(version.changes)} Earlier versions stay in the plan's version list.`] : []),
    ].join('\n\n');
    await streamAnswer(answer, emit, emitRuntime);
    const status = ctx.planArtifactRequest.status === 'ready' ? 'verified' : 'needs_review';
    await emitRuntime('run.completed', {
      status,
      phase: status,
      filesChanged: [artifact.filePath],
    });
    emit({ type: 'agent_done', summary: answer, filesChanged: [artifact.filePath] });
    return;
  }

  // Guarantee a previewable plan: the model never called write_plan_artifact (or ran out of turns),
  // so synthesize an evidence-grounded plan from the gathered context. A plan file must ALWAYS exist.
  const fallback = await emitTool(
    emit,
    emitRuntime,
    'write_plan_artifact',
    { inspectedFiles: context.selectedFiles, synthesized: true },
    async () =>
      host.planning.writePlanArtifact(
        root,
        request.sessionId,
        request.projectName,
        prompt,
        context,
        validationCommands,
      ),
  );
  emit({ type: 'plan_markdown_created', filePath: fallback.filePath, content: fallback.content });
  const fallbackVersion = await recordVersion(fallback.filePath, fallback.content);
  todos.forEach((_, index) =>
    emit({ type: 'todo_updated', todoId: `todo:${runId}:${index}`, done: true }),
  );
  const answer = [
    buildPlanFinalResponse({
      projectName: request.projectName,
      planPath: fallback.filePath,
      planContent: fallback.content,
      inspectedFiles: context.files.map((file) => ({ path: file.path, summary: file.summary })),
      validationCommands: validationCommands.map((command) => ({
        command: [command.command, ...command.args].join(' '),
        reason: command.reason,
      })),
    }),
    ...(revision ? [`What changed: ${describePlanChanges(fallbackVersion.changes)}`] : []),
    'Note: this plan was auto-synthesized from the gathered evidence because the model did not finalize one itself. Review it before building.',
  ].join('\n\n');
  await streamAnswer(answer, emit, emitRuntime);
  await emitRuntime('run.completed', {
    status: 'needs_review',
    phase: 'needs_review',
    filesChanged: [fallback.filePath],
  });
  emit({ type: 'agent_done', summary: answer, filesChanged: [fallback.filePath] });
}

/** A plan file's text, or empty when it cannot be read. Only called with a plan path the run has already checked. */
async function readPlanFile(root: string, filePath: string): Promise<string> {
  return fs.readFile(path.join(root, filePath), 'utf8').catch(() => '');
}
