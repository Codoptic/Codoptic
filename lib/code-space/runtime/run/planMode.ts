import { type ContextGraphResult } from '../contextGraphEngine';
import { type TerminalCommand } from '../terminalPolicy';
import { type AgentEventType } from '../events';
import { type LoadedInstruction } from '../instructionLoader';
import { assessPromptAmbiguity, type ContextSufficiencyReport } from '../workflowPolicy';
import { type MemoryContext } from '../memoryManager';
import { ToolExecutor, type CodeAgentContext, type LedgerEntry } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { TodoBoard } from '../todoBoard';
import { loadUserHooks } from '../userHooks';
import { ToolBudget } from '../toolBudget';
import { type ProviderSession } from '@/lib/agent/providers';
import { CodeAgentLoop, type CodeAgentLoopOptions } from '../codeAgentLoop';
import {
  PLAN_MODE_TOOL_SPECS,
  buildPlanSystemPrompt,
  buildPlanSeedMessage,
  buildPlanFinalizationDirective,
} from '../planAgentLoop';
import { formatConstitution } from '../contextAssembler';
import { takePausedPlanThread, savePausedPlanThread } from '../planThreadStore';
import { SubagentRunner } from '../subagentRunner';
import { tightenAgentSummary, buildPlanFinalResponse } from '../responsePolicy';
import { runValidationPhase } from './validationPhase';
import { AgentRuntimeEmit, AgentRuntimeRequest } from './schemas';
import { emitTool, resolveMaxTurns, resolveProviderCredentials, streamAnswer } from './shared';
import type { RuntimeHost } from './host';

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
    const answer = `The "${request.providerId}" provider is not configured (no API key found), so Plan mode cannot research the repository and author a grounded plan. Add a provider key and retry.`;
    await streamAnswer(answer, emit, emitRuntime);
    await emitRuntime('run.completed', {
      status: 'needs_review',
      phase: 'needs_review',
      filesChanged: [],
    });
    emit({ type: 'agent_done', summary: answer, filesChanged: [] });
    return;
  }

  const clarificationAnswers = [...request.messages]
    .reverse()
    .find(
      (message) =>
        message.role === 'user' && message.content.includes('Plan clarification answers:'),
    )?.content;

  const ambiguity = assessPromptAmbiguity({
    prompt,
    context,
    hasClarificationAnswers: Boolean(clarificationAnswers),
  });

  const ctx: CodeAgentContext = {
    root,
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
    userHooks: await loadUserHooks(root),
  };

  const budget = new ToolBudget(request.toolBudget, resolveMaxTurns(request.toolBudget));
  const session: ProviderSession = {
    id: request.providerId,
    model: request.model,
    endpoint: credentials.endpoint,
    apiKey: credentials.apiKey || 'local',
  };
  const loopOptions: CodeAgentLoopOptions = {
    session,
    budget,
    signal,
    tools: PLAN_MODE_TOOL_SPECS,
    constitution: formatConstitution(loadedInstructions),
    task: prompt,
  };

  const loop = new CodeAgentLoop(new ToolExecutor(ctx.registry, ctx.permission));
  // Resume the thread that asked the questions when the user is answering them (H10).
  const paused = clarificationAnswers
    ? await takePausedPlanThread(request.sessionId, prompt)
    : null;
  if (paused) {
    loop.importThread(paused.messages);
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
    loop.seed(
      buildPlanSystemPrompt(
        request.projectName,
        loadedInstructions.map((item) => item.path),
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
        clarificationAnswers,
        request.model,
        ambiguity,
        memoryContext,
      ),
    );
    await loop.run(ctx, loopOptions);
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

  if (ctx.planClarification && !ctx.planArtifactRequest) {
    await savePausedPlanThread({
      sessionId: request.sessionId,
      prompt,
      messages: loop.exportThread(),
      savedAt: Date.now(),
    }).catch(() => undefined);
    await emitRuntime('plan.updated', { phase: 'awaiting_clarification' });
    emit({ type: 'clarifying_questions_created', questions: ctx.planClarification.questions });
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

  if (ctx.planArtifactRequest && ctx.permissionMode === 'code') {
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
    loopOptions.tools = (await import('../toolExecutor')).CODE_MODE_TOOL_SPECS;
    const implemented = await loop.continueWith(
      'Plan permission released. Implement the accepted plan on this same thread.',
      ctx,
      loopOptions,
    );
    if (ctx.ledger.size) {
      const subagentRunner = new SubagentRunner(ctx, session, request.projectName);
      await runValidationPhase(host, {
        projectName: request.projectName,
        root,
        prompt,
        runId,
        todos,
        validationCommands,
        ctx,
        loop,
        loopOptions,
        subagentRunner,
        loopSummary: implemented.summary,
        emit,
        emitRuntime,
        signal,
      });
      return;
    }
    const answer =
      tightenAgentSummary(implemented.summary) || `Plan written to ${artifact.filePath}.`;
    await streamAnswer(answer, emit, emitRuntime);
    await emitRuntime('run.completed', {
      status: 'needs_review',
      phase: 'needs_review',
      filesChanged: [artifact.filePath],
    });
    emit({ type: 'agent_done', summary: answer, filesChanged: [artifact.filePath] });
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
    todos.forEach((_, index) =>
      emit({ type: 'todo_updated', todoId: `todo:${runId}:${index}`, done: true }),
    );
    const answer = buildPlanFinalResponse({
      projectName: request.projectName,
      planPath: artifact.filePath,
      planContent: artifact.content,
      inspectedFiles: context.files.map((file) => ({ path: file.path, summary: file.summary })),
      validationCommands: validationCommands.map((command) => ({
        command: [command.command, ...command.args].join(' '),
        reason: command.reason,
      })),
    });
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
