import { skillHint } from '../skills';
import { appNoteOf } from '../appNote';
import { runEffortFor } from '../runEffort';
import { type ContextGraphResult } from '../contextGraphEngine';
import { instructionPaths } from '../instructionLoader';
import { resolveRunSkills } from '../skillLoader';
import { mergeExtraDirs } from '../extraDirs';
import { loadExtraDirs } from '../sessionExtraDirs';
import { type AgentEventType } from '../events';
import { transitionRunState, type CodeSpaceRunState } from '../runState';
import { type LoadedInstruction } from '../instructionLoader';
import { type ContextSufficiencyReport } from '../workflowPolicy';
import { formatMemoryContext, type MemoryContext } from '../memoryManager';
import {
  ToolExecutor,
  ASK_MODE_TOOL_SPECS,
  type CodeAgentContext,
  type LedgerEntry,
} from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { TodoBoard } from '../todoBoard';
import { loadUserHooks } from '../userHooks';
import { ToolBudget } from '../toolBudget';
import { type ProviderSession } from '@/lib/agent/providers';
import { CodeAgentLoop, buildCodeSystemPrompt, buildReadOnlySeedMessage } from '../codeAgentLoop';
import { formatConstitution } from '../contextAssembler';
import { agentMessageText } from '@/lib/code-space/agent/displaySanitizer';
import { AgentRuntimeEmit, AgentRuntimeRequest } from './schemas';
import { finishCancelled, missionFor, resolveProviderCredentials, streamAnswer } from './shared';
import type { RuntimeHost } from './host';
import { createRunSpendMeter } from '../spendMeter';
import { loadSessionConversation, saveSessionConversation } from './sessionConversation';
import { providerNotSetUpAnswer } from '@/lib/health/providers';

export async function finishAsk(
  host: RuntimeHost,
  request: AgentRuntimeRequest,
  root: string,
  prompt: string,
  context: ContextGraphResult,
  emit: AgentRuntimeEmit,
  emitRuntime: (type: AgentEventType, payload: unknown) => Promise<void>,
  runId: string,
  state: CodeSpaceRunState,
  loadedInstructions: LoadedInstruction[],
  sufficiency: ContextSufficiencyReport,
  memoryContext: MemoryContext,
  signal?: AbortSignal,
) {
  const credentials = await resolveProviderCredentials(root, request);
  if (!credentials.apiKey && request.providerId !== 'local') {
    const answer = providerNotSetUpAnswer(request.providerId, 'Ask mode cannot inspect the repository');
    await streamAnswer(answer, emit, emitRuntime);
    await emitRuntime('run.completed', {
      status: 'needs_review',
      phase: 'needs_review',
      filesChanged: [],
    });
    emit({ type: 'agent_done', summary: answer, filesChanged: [] });
    return;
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
    autonomy: 'suggest_only',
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
    permissionMode: 'ask',
    // Enforced when a call runs, not only when tools are offered: a stray question tool call ended the run and lost its questions.
    allowedToolNames: new Set(ASK_MODE_TOOL_SPECS.map((spec) => spec.name)),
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
  const loop = new CodeAgentLoop(new ToolExecutor(ctx.registry, ctx.permission));
  const systemPrompt = buildCodeSystemPrompt(
    request.projectName,
    instructionPaths(loadedInstructions),
    'suggest_only',
    'ask',
    loadedInstructions.some((item) => item.trusted === true),
    diskSkills,
  );
  // The session's earlier conversation comes first, as in code mode: a follow-up sees what was asked and answered before it.
  const conversation = await loadSessionConversation(request, root);
  if (conversation.prior) {
    loop.importThread(conversation.prior.messages);
    loop.replaceSystemPrompt(systemPrompt);
    // The current memory replaces the copy the conversation kept, as in code mode; the new message comes after it.
    loop.setMemoryBlock(formatMemoryContext(memoryContext));
    loop.appendUserMessage(prompt + skillHint(prompt, diskSkills) + appNoteOf(request));
  } else {
    loop.seed(systemPrompt, await buildReadOnlySeedMessage(root, prompt, context, request.model, memoryContext) + skillHint(prompt, diskSkills) + appNoteOf(request));
  }
  let result;
  try {
    result = await loop.run(ctx, {
      session,
      budget,
      signal,
      spend: ctx.spendMeter,
      tools: ASK_MODE_TOOL_SPECS,
      constitution: formatConstitution(loadedInstructions),
      task: prompt,
      mission: missionFor(request, root),
    });
  } finally {
    // Saved whether the answer came or the run was stopped, so the next message still sees this one (as code mode does).
    await saveSessionConversation(request, root, conversation, loop.exportThread()).catch((error: unknown) =>
      emitRuntime('run.persistence.failed', { what: 'session thread', reason: error instanceof Error ? error.message : String(error) }).catch(() => undefined),
    );
  }
  if (result.stopReason === 'aborted' || signal?.aborted) {
    await finishCancelled(ctx, emit, emitRuntime);
    return;
  }
  const answer = agentMessageText(result.summary) || 'Ask mode finished without a summary.';
  await streamAnswer(answer, emit, emitRuntime);
  await emitRuntime('validation.completed', {
    status: 'passed',
    summary: 'Ask mode completed read-only.',
  });
  await emitRuntime('run.completed', {
    status: 'verified',
    phase: 'verified',
    filesChanged: [],
    state: transitionRunState(state, 'verified'),
  });
  emit({ type: 'agent_done', summary: answer, filesChanged: [] });
}
