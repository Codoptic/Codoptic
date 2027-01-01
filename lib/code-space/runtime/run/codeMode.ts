import { CheckAhead } from '../independentTests/ahead';
import { givenOfMessages } from '@/lib/documents/givenWords';
import { unsourcedLine } from '@/lib/documents/figureGate';
import { runEffortFor } from '../runEffort';
import { redactSecretText } from '@/lib/security/secrets';
import { readBrowserSettings } from '@/lib/browser-bridge/install';
import { isMacControlOn } from '@/lib/mac-control/helper';
import { restoreProposals, savedProposals } from '../savedProposals';
import { approvalIsLimited, runIsUnattended, unattendedWaitCeilingMs } from '../unattendedRun';
import { safeReadTextFile } from '../repoMap';
import { registerLiveRunThread } from '../liveRunThreads';
import { planBuildList } from '../buildList';
import { changeJudge } from '../changeAsked';
import { saidOf } from '../saidSoFar';
import { instructionPaths } from '../instructionLoader';
import { refreshRunSkills, resolveRunSkills } from '../skillLoader';
import { mcpWorkspaceTrusted, startRunMcp } from '../mcp/runtime';
import { currentAppSeams, finishAppRun, planAppRun } from '../mcp/appRun';
import { SIGN_IN_CODE } from '../mcp/appNotices';
import { parseMcpToolName } from '../mcpRuntime';
import { requestMcpToolChangeApproval } from '../mcp/approvalPrompt';
import { fileSpec } from '../mcp/configFile';
import { isFullAccess } from '../fullAccess';
import { preloadedMcpNames, requestedMcpNames, withToolSearch } from '../mcp/loadout';
import { CATALOGUE } from '@/lib/plugins/catalogue';
import { catalogueWords } from '../mcp/toolRank';
import { connectedAppsLine, filesNote } from '../mcp/connectedLine';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { usageScope } from '@/lib/analytics/scope';
import { type ContextGraphResult } from '../contextGraphEngine';
import { type TerminalCommand } from '../terminalPolicy';
import { type AgentEventType } from '../events';
import { type LoadedInstruction } from '../instructionLoader';
import { buildRecallDirective, type ContextSufficiencyReport } from '../workflowPolicy';
import { formatMemoryContext, type MemoryContext } from '../memoryManager';
import { extractBuildPlanPath } from '@/lib/code-space/planBuild';
import { ContextLedger } from '../contextLedger';
import { getCodeSpaceStore } from '../serverStore';
import {
  ToolExecutor,
  buildEditEscalationDirective,
  type LedgerEntry,
  type CodeAgentContext,
} from '../toolExecutor';
import { type FileCheckpoint } from '../checkpointManager';
import { createImplementationContract, summarizeContract } from '../implementationContract';
import { WorkTracker } from '../workTracker';
import { BrowserController } from '../browserController';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { TodoBoard } from '../todoBoard';
import { runFolderName } from '../runFolderName';
import { removeScratchFiles } from '../agentScratch';
import { recoverInterruptedBaseline } from '../validationBaseline';
import { createRunSpendMeter } from '../spendMeter';
import { loadUserHooks } from '../userHooks';
import { skillHint } from '../skills';
import { appNoteOf } from '../appNote';
import { agentIndexLines, resolveAgents, userAgentsRoot } from '../customAgents';
import { createHash } from 'node:crypto';
import { LONG_WORK_TURNS, ToolBudget } from '../toolBudget';
import { type ProviderSession } from '@/lib/agent/providers';
import { loadEnvironmentContract } from '../environmentContract';
import {
  CodeAgentLoop, type CodeAgentLoopResult,
  buildCodeSystemPrompt,
  buildCodeSeedMessage,
  type CodeAgentLoopOptions,
} from '../codeAgentLoop';
import { keepSessionRecords } from '../sessionRecords';
import { clipGoal, updateMission, type MissionRecord } from '../missionStore';
import { RESTART_HEADING, saidByPerson } from '@/lib/code-space/clarificationAnswers';
import { stopRunJobs } from '../tools/terminalTools';
import { isFallingAsleep } from '../tools/waitTool';
import { formatConstitution } from '../contextAssembler';
import { SubagentRunner } from '../subagentRunner';
import { getEventStore } from '../eventStore';
import { runWorkflowForChat } from '../workflows/workflowRun';
import { workflowRunsDir, type WorkflowRunCall } from '../workflows/workflowChat';
import { loadSessionThread, saveSessionThread, threadDigest, type TurnMark } from '../sessionThreadStore';
import { extraDirNote, mergeExtraDirs } from '../extraDirs';
import { jsonSchemaNote } from '@/lib/code-space/cli/jsonSchema';
import { loadExtraDirs, saveExtraDirs } from '../sessionExtraDirs';
import { CoalescedSave } from '../coalescedSave';
import { RunWorker } from '../runWorker';
import { addWorktree, handOffWorktree } from '../worktreeManager';
import { finishEnteredWorktree, resumeEnteredWorktree } from '../tools/vcsTools';
import { changeJournal } from '../loopJournal/store';
import { recordRewindSnapshot } from '../rewindStore';
import { shareRunChanges } from '../workspaceLock';
import { takeRunSnapshot } from '../snapshots/runSnapshot';
import { type DelegationReport } from '../delegationPlanner';
import { savePendingValidation } from '../pendingValidation';
import { buildCodeProposalResponse } from '../responsePolicy';
import { agentMessageText } from '@/lib/code-space/agent/displaySanitizer';
import { HookRunner } from '../hookRunner';
import { runValidationPhase } from './validationPhase';
import { AgentRuntimeEmit, AgentRuntimeRequest } from './schemas';
import {
  buildAggregatedDiff,
  readPlanMarkdown,
  resolveProviderCredentials,
  streamAnswer,
  finishCancelled,
  missionFor,
} from './shared';
import type { RuntimeHost } from './host';
import { driveToGoal, throughOutages } from './goalDriver';
import { takeFinishRequest } from '../finishRequest';
import { goalApprovalTimeoutMs } from '../pendingToolApproval';
import { GoalEvidence } from '../goalEvidence';
import { Mission } from '../mission/mission';
import { closeRunTime, loadGoal, updateGoal, updateRun, type GoalRecord } from '../goalStore';
import { prepareBrief } from '../independentTests/brief';
import { projectStatePath } from '@/lib/code-space/projectStateDir';
import { noteSessionAgent, sessionAgents } from '@/lib/agents/outside/conversations';
import type { OutsideAgentId } from '@/lib/agents/outside/types';
import { outsideAgent } from '@/lib/agents/outside/registry';
import { missedWords, OutsideLoop } from './outsideLoop';
import { NEWEST_NOTE } from '../compactionEngine';
import { providerNotSetUpAnswer } from '@/lib/health/providers';

const MISSION_JOURNAL = 'Round 1 of the loop journal is already open. Do the work, then record its stages in order with loop_journal, several in one call, each with its evidence; Revalidate comes last and decides the round. This run cannot finish until the journal records a complete round. Run the project\'s checks before you finish.';

function offerMissionJournal(ctx: CodeAgentContext): void {
  ctx.loadedTools ??= new Set();
  ctx.loadedTools.add('loop_journal');
}

/** A mission starts with its journal open, so the first stage is due without the model having to invent the loop. */
async function startMissionJournal(ctx: CodeAgentContext): Promise<void> {
  offerMissionJournal(ctx);
  const sessionId = ctx.sessionId;
  if (!sessionId) return;
  await changeJournal(sessionId, (journal) => {
    if (journal.rounds.length) return;
    const now = Date.now();
    journal.rounds.push({ n: 1, startedAt: now, entries: [] });
    journal.updatedAt = now;
  });
}

/**
 * Note where the user turn just appended starts in the thread, so a fork can cut the thread there. A restarted goal
 * is not a turn the person sent, so it gets no mark (its ordinal would not match the page's messages).
 */
export function recordTurnMark(holder: CodeRunHolder, loop: CodeAgentLoop, resumed: boolean | undefined, ordinal: number, runId?: string): void {
  if (resumed) return;
  const thread = loop.exportThread();
  const index = thread.length - 1;
  const last = thread[index];
  if (last?.role !== 'user') return;
  holder.turnMarks = [...(holder.turnMarks ?? []).filter((mark) => mark.ordinal < ordinal && mark.index < index), { ordinal, index, digest: threadDigest(last.content), runId }];
}

/**
 * Code mode keeps one conversation per session: the thread a run ends with is saved, and the next
 * message in the same session continues it instead of starting a model that never saw the earlier turns.
 */
export async function finishCode(...args: CodeRunArgs) {
  const holder: CodeRunHolder = {};
  const [, request, root] = args;
  // args[7] is the run's emitRuntime (see runCode). A failed save is reported to the client rather than
  // dropped, so the user knows the next message will not continue this conversation (audit CL-3).
  const emitRuntime = args[7];
  const options: CodeRunOptions = args[14] ?? {};
  // The page does not know the message a restart added, so it is not counted: counted, the person's next message would
  // look like a rewind and lose the thread.
  const userMessageCount = request.messages.filter((message) => message.role === 'user').length - (options.resumed ? 1 : 0);
  // A baseline interrupted by a crash or a kill left the original files in place: put the last run's edits back first.
  const recovered = await recoverInterruptedBaseline(root).catch(() => 0);
  if (recovered) await emitRuntime('checkpoint.restored', { reason: 'interrupted validation baseline', files: recovered }).catch(() => undefined);
  // A side question reads this run's conversation through the live registry (liveRunThreads.ts). The entry is removed when
  // the run ends, in agentRuntime.
  const runId = args[8];
  registerLiveRunThread({
    runId,
    sessionId: request.sessionId,
    root,
    providerId: request.providerId,
    model: request.model,
    apiKey: request.apiKey,
    endpoint: request.endpoint,
    exportThread: () => holder.loop?.exportThread() ?? [],
  });
  const reportSaveFailure = (error: unknown) =>
    emitRuntime('run.persistence.failed', {
      what: 'session thread',
      reason: error instanceof Error ? error.message : String(error),
    }).catch(() => undefined);
  const saveThread = async (pendingChanges: CodeRunHolder['pendingChanges']) => {
    const messages = holder.loop?.exportThread() ?? [];
    if (!request.sessionId || messages.length < 2) return;
    const worktreeId = holder.readWorktree?.();
    const extraDirs = holder.readExtraDirs?.();
    if (extraDirs?.length) await saveExtraDirs(request.sessionId, root, extraDirs).catch(() => undefined);
    await saveSessionThread({ sessionId: request.sessionId, root, messages, savedAt: Date.now(), turns: (holder.turnsBefore ?? 0) + 1, userMessageCount: holder.savedCount ?? userMessageCount, pendingChanges, turnMarks: holder.turnMarks, ...(worktreeId ? { worktreeId } : {}), ...(extraDirs?.length ? { extraDirs } : {}) });
  };
  // The thread used to be saved only when the run ended, so a server that stopped mid-run lost the user's message and hours
  // of work, while the run's record said the conversation was saved. It is saved at the start of every turn, with the files
  // changed so far, as a pause does: the message that continues it owns those changes.
  let failureReported = false;
  const turnSaves = new CoalescedSave(() =>
    saveThread(holder.changes?.()).catch(async (error: unknown) => {
      if (failureReported) return;
      failureReported = true;
      await reportSaveFailure(error);
    }),
  );
  holder.onTurn = () => {
    turnSaves.request();
    options.onTurn?.();
  };
  try {
    await usageScope.run({ project: path.basename(request.projectRoot), runId, sessionId: request.sessionId }, () => runCode(holder, ...args));
  } finally {
    // Background jobs belong to this run and end with it (audit F1), unless it only sleeps: the run that wakes takes them over.
    if (!isFallingAsleep(args[8])) stopRunJobs(args[8]);
    await holder.cleanup?.().catch(() => undefined);
    const loop = holder.loop;
    if (loop && request.sessionId) {
      await turnSaves.settled();
      await saveThread(holder.pendingChanges).catch(reportSaveFailure);
    } else if (!loop && request.sessionId) {
      // The run failed before its loop existed. The saved thread then lacks the user's new message, and
      // the next turn would silently drop it. Append that message to the saved thread (audit CL-2).
      const latest = [...request.messages].reverse().find((message) => message.role === 'user');
      const previous = latest ? await loadSessionThread(request.sessionId, root).catch(() => null) : null;
      if (latest && previous) {
        await saveSessionThread({
          sessionId: request.sessionId,
          root,
          messages: [...previous.messages, { role: 'user', content: latest.content }],
          savedAt: Date.now(),
          turns: previous.turns + 1,
          userMessageCount: request.continuesSession === true && !options.resumed && !request.wakes ? (previous.userMessageCount ?? 0) + 1 : userMessageCount,
          pendingChanges: previous.pendingChanges,
          turnMarks: previous.turnMarks,
          worktreeId: previous.worktreeId,
          extraDirs: previous.extraDirs,
        }).catch(reportSaveFailure);
      }
    }
  }
}

/**
 * Put the files a paused run had changed back into the ledger of the run that continues it, with the
 * content from before the pause as their before-state. Files now back to that state are left out.
 */
export async function restorePendingChanges(
  ledger: Map<string, LedgerEntry>,
  root: string,
  pending: Array<{ path: string; beforeContent: string; existedBefore: boolean }> = [],
): Promise<void> {
  for (const change of pending) {
    if (ledger.has(change.path)) continue;
    const now = await safeReadTextFile(root, change.path);
    // A null read can also mean binary or too large; only a missing file is a deletion.
    const missing = now == null && !(await fs.stat(path.join(root, change.path)).then(() => true, () => false));
    if (now == null && !missing) continue;
    const deleted = missing && change.existedBefore;
    if (!deleted && (now ?? '') === change.beforeContent) continue;
    ledger.set(change.path, { beforeContent: change.beforeContent, afterContent: now ?? '', deleted, existedBefore: change.existedBefore });
  }
}

/**
 * What this message means for the mission. The first request is its goal and later ones are directions. The harness's own note after
 * a restart is neither: taken for the goal, it told the agent for the rest of the run that its task was to carry on.
 */
export function noteMission(mission: Pick<MissionRecord, 'goal' | 'directions'>, prompt: string, resumed: boolean): void {
  const at = resumed ? prompt.indexOf(RESTART_HEADING) : -1;
  const said = (at >= 0 ? prompt.slice(0, at) : prompt).trim();
  const fresh = !mission.goal || mission.goal.startsWith(RESTART_HEADING);
  if (!said) return;
  if (fresh) mission.goal = clipGoal(said);
  else if (!resumed) mission.directions.push(clipGoal(said));
}

type CodeRunArgs = Parameters<typeof runCode> extends [unknown, ...infer Rest] ? Rest : never;
export interface CodeRunOptions {
  goal?: GoalRecord;
  /** Makes this run's request a goal, and the run that goal's. */
  adoptGoal?: (condition: string) => Promise<GoalRecord | null>;
  /** The last message came from the harness (a restart after a server stop), not from the person's conversation. */
  resumed?: boolean;
  /** The run a stopped server left: its proposed changes are taken over. */
  resumedFrom?: string;
  /** Called at the start of every turn. */
  onTurn?: () => void;
  /** One round of an improve goal: nobody answers it, so an unanswered question is declined after the goal limit. */
  improveRound?: boolean;
  /** A comparison run: nobody answers, so nothing that needs an answer is parked (see CodeAgentContext.nobodyAnswers). */
  nobodyAnswers?: boolean;
  /** A saved workflow to run instead of the model loop (set on the server by agentRuntime, from the person's message). */
  workflow?: WorkflowRunCall;
}
interface CodeRunHolder {
  loop?: CodeAgentLoop;
  /** Saves the thread; the loop calls it at the start of every turn. */
  onTurn?: () => void;
  /** User turns the thread had absorbed before this run. */
  turnsBefore?: number;
  /** The saved count of user messages when a terminal or editor client continues the session (see runCode). */
  savedCount?: number;
  /** Where each user turn starts in the thread, so a fork can cut it there (see TurnMark). */
  turnMarks?: TurnMark[];
  /** The files this run has changed so far. */
  changes?: () => NonNullable<CodeRunHolder['pendingChanges']>;
  /** Removes what this run left in the repository (the helper test scripts). */
  cleanup?: () => Promise<void>;
  /** Files changed before the run paused to ask the user, carried into the run the answer starts. */
  pendingChanges?: Array<{ path: string; beforeContent: string; existedBefore: boolean }>;
  /** The worktree this run is in, read when the conversation is saved. */
  readWorktree?: () => string | undefined;
  readExtraDirs?: () => string[] | undefined;
}

/** Delete this run's helper test folder, then .agent/tests and .agent themselves if nothing else is left. */
async function removeRunTestScripts(root: string, runId: string): Promise<void> {
  const testsDir = path.join(root, '.agent', 'tests');
  await fs.rm(path.join(testsDir, runFolderName(runId)), { recursive: true, force: true });
  for (const dir of [testsDir, path.join(root, '.agent')]) {
    const left = await fs.readdir(dir).catch(() => null);
    if (left && left.length === 0) await fs.rmdir(dir).catch(() => undefined);
  }
}

/** The other agent of this run, in the conversation it had in this session, with what was said there since. */
async function openOutside(executor: ToolExecutor, request: AgentRuntimeRequest & { agent?: { id: OutsideAgentId; model?: string; effort?: 'low' | 'medium' | 'high' } }, root: string): Promise<OutsideLoop> {
  const { id, model, effort } = request.agent!;
  const { last, agents } = await sessionAgents(request.sessionId);
  const earlier = request.messages.slice(0, -1);
  const known = agents[id];
  // Gone back to an earlier message, its conversation holds what no longer counts. In another folder it is another conversation.
  const usable = known && known.cwd === root && known.said <= earlier.length ? known : undefined;
  return new OutsideLoop(executor, {
    agent: await outsideAgent(id), model, effort,
    resume: usable?.id,
    missed: usable && last === id && !usable.unheard ? undefined : missedWords(usable ? earlier.slice(usable.said) : earlier) || undefined,
    keep: (conversation, heard) => noteSessionAgent(request.sessionId, id, { id: conversation, cwd: root, ...(heard ? { said: request.messages.length } : { said: usable?.said ?? 0, unheard: true }) }),
  });
}

async function runCode(
  holder: CodeRunHolder,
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
  options: CodeRunOptions = {},
) {
  const credentials = await resolveProviderCredentials(root, request);
  if (!credentials.apiKey && request.providerId !== 'local' && !request.agent) {
    const answer = providerNotSetUpAnswer(request.providerId, 'Code mode cannot run autonomously');
    await streamAnswer(answer, emit, emitRuntime);
    await emitRuntime('run.completed', {
      status: 'needs_review',
      phase: 'needs_review',
      filesChanged: [],
    });
    emit({ type: 'agent_done', summary: answer, filesChanged: [] });
    return;
  }

  // Before anything of this run touches them. A message the harness sent is not one a person can go back to.
  if (request.sessionId && !options.resumed) await keepSessionRecords(root, request.sessionId, runId).catch((error: unknown) => console.error('[rewind] session records not kept', error instanceof Error ? error.message : error));
  await emitRuntime('plan.updated', { phase: 'proposing_patch' });
  const buildPlanPath = extractBuildPlanPath(prompt);
  const contextLedger = new ContextLedger(runId);
  const coworkingRun = await host.coworking.create({
    runId,
    sessionId: request.sessionId,
    projectId: request.projectName,
    projectRoot: root,
    prompt,
  });
  await emitRuntime('coworking.run.created', {
    runId,
    phase: coworkingRun.phase,
    syncMode: coworkingRun.syncMode,
    artifactsPath: projectStatePath(root, 'runs', runId.replace(/[^a-zA-Z0-9_.-]+/g, '-')),
  });
  const store = getCodeSpaceStore();
  const ledger = new Map<string, LedgerEntry>();
  shareRunChanges(root, runId, ledger);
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

  const extraDirs = mergeExtraDirs(request.sessionId ? await loadExtraDirs(request.sessionId, root) : [], request.extraDirs);
  const diskSkills = await resolveRunSkills(root, loadedInstructions, extraDirs);
  /** On record for the run, and as a line the person sees: a server that is missing changes what the agent can do. */
  const serverFailed = async (server: string, reason: string) => {
    await emitRuntime('mcp.server.failed', { server, reason });
    const said = redactSecretText(reason).replace(/\s+/g, ' ').slice(0, 300);
    await emit({ type: 'agent_status', status: { id: `status:${runId}:tool-server:${server}`, title: server === 'configuration' ? 'A tool server setting was not used.' : `The tool server “${server.slice(0, 80)}” is not available in this run.`, detail: said, phase: 'setup', status: 'warning', createdAt: Date.now() } });
  };
  // The Plugins page is read once before any server starts: an app switched off for the coding agent is not started (appRun.ts).
  const appPlan = await planAppRun();
  const runMcp = await startRunMcp(root, mcpWorkspaceTrusted(loadedInstructions), undefined, {
    include: (server) => appPlan.include(server),
    onFailure: (server, reason) => void serverFailed(server, reason),
    // A tool added during the run: the card is raised now. Full Access accepts it there and then, so it is offered at once.
    onHeld: async (server, held) => {
      const spec = runMcp.servers.find((item) => item.name === server);
      if (!spec) return false;
      const file = fileSpec(spec);
      if (!file) return false;
      await requestMcpToolChangeApproval({ root, spec: file, held, emitRuntime: (type, payload) => emitRuntime(type, payload) });
      return isFullAccess();
    },
  });
  holder.cleanup = () => runMcp.manager.close();
  // What each app tool may do, from the Plugins page's answers (appRun.ts). A tool of another server keeps today's rule.
  const appRun = await finishAppRun(
    appPlan,
    runMcp.manager.toolSpecs().map((spec) => ({ name: spec.name, server: parseMcpToolName(spec.name)?.server ?? '' })),
    new Set(runMcp.servers.filter((server) => server.scope === 'user').map((server) => server.name)),
    currentAppSeams(),
    () => new Set(runMcp.manager.startFailures().filter((failure) => failure.code === SIGN_IN_CODE).map((failure) => failure.server)),
  );
  // An approved server that changed a tool, or added one, since the person accepted it: its tools are held back and the person is asked.
  // An approved server that could not start gives the model no tools: say so, with the reason, instead of leaving it silent.
  for (const failure of runMcp.manager.startFailures()) await serverFailed(failure.server, failure.reason);
  for (const finding of runMcp.findings) await serverFailed('configuration', finding);
  // Tools held at the start are put to the person the same way as ones added during the run (audit F2).
  for (const spec of runMcp.servers) await runMcp.manager.offerHeld(spec.name);
  // The run's requirement ledger, picked up again when the same request is restarted (workTracker.ts).
  const work = await WorkTracker.open(root, request.sessionId, createImplementationContract(prompt, await readPlanMarkdown(root, buildPlanPath)));
  const ctx: CodeAgentContext = {
    runStartedAt: Date.now(),
    goesOnByItself: Boolean(options.resumed || request.wakes),
    ...(options.nobodyAnswers ? { nobodyAnswers: true } : {}),
    diskSkills,
    liveSkills: true,
    mcp: runMcp.manager,
    appRun,
    root,
    extraDirs,
    mainRoot: request.projectRoot,
    runId,
    projectId: request.projectName,
    sessionId: request.sessionId,
    autonomy: request.autonomy,
    emit,
    emitRuntime,
    ledger,
    patchHistory: [],
    implementationContract: work.contract,
    work,
    proposedFiles: new Set<string>(),
    proposedLedger: new Map(),
    editFailures: new Map(),
    // Nothing is read yet. The first message only outlines a few evidence files, and counting the whole bundle as read let a
    // resumed run replace finished files with shorter ones it wrote blind.
    readFiles: new Set<string>(),
    artifacts: new Map(),
    checkpoints: [],
    memoryUpdateProposals: [],
    contextLedger,
    browser: new BrowserController(),
    registry: createDefaultToolRegistry(),
    permission: new PermissionManager(),
    terminal: new TerminalRunner(),
    onCheckpoint: persistCheckpoint,
    signal,
    todoBoard: await TodoBoard.forSession(root, request.sessionId, runId),
    permissionMode: 'code',
    frozenTestRoots: [`.agent/tests/${runFolderName(runId)}/`],
    userRequest: prompt,
    personSaid: saidByPerson(request.messages),
    given: () => givenOfMessages(holder.loop?.exportThread() ?? [], saidByPerson(request.messages)),
    scratchFiles: new Set<string>(),
    spendMeter: createRunSpendMeter(request.providerId),
    userHooks: await loadUserHooks(root),
    planSnapshotHash: createHash('sha256')
      .update((await readPlanMarkdown(root, buildPlanPath)) || prompt)
      .digest('hex'),
    onBeforeCompact: async () => {
      if (ctx.contextLedger) await host.coworking.persistLedger(runId, ctx.contextLedger);
    },
  };
  if (options.resumedFrom && request.autonomy === 'suggest_only') await restoreProposals(ctx, await savedProposals(options.resumedFrom, root));
  emit({ type: 'coverage_updated', contract: ctx.implementationContract! });
  // Another agent has no tool that fills this in, so the line would stand there unanswered.
  if (!request.agent) emit({
    type: 'agent_status',
    status: {
      id: `status:${runId}:contract`,
      title: 'Acceptance criteria',
      detail: summarizeContract(ctx.implementationContract),
      phase: 'proposing_patch',
      status: 'running',
      createdAt: Date.now(),
    },
  });

  const newBudget = () => new ToolBudget(request.maxToolCalls);
  const budget = newBudget();
  let goal = options.goal;
  // A question nobody answers is declined after the same time for a goal and for a scheduled run, so neither hangs forever.
  if (approvalIsLimited({ goal: goal !== undefined, unattended: request.unattended, improveRound: options.improveRound })) ctx.approvalTimeoutMs = goalApprovalTimeoutMs();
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
  const env = await loadEnvironmentContract(root);
  const loopOptions: CodeAgentLoopOptions = {
    session,
    budget,
    signal,
    spend: ctx.spendMeter,
    constitution: formatConstitution(loadedInstructions),
    task: prompt,
    mission: missionFor(request, root),
    requireCompletionCall: true,
    onTurn: () => holder.onTurn?.(),
    unattendedWaitMs: unattendedWaitCeilingMs({ goal, unattended: request.unattended }),
  };

  // The user's and a trusted repository's custom agents. A failure to read them never stops the run.
  const customAgents = await resolveAgents({ projectRoot: root, projectTrusted: loadedInstructions.some((item) => item.trusted === true), userRoot: userAgentsRoot() })
    .then((resolved) => resolved.agents)
    .catch(() => []);
  ctx.customAgents = customAgents;
  // Helpers that an earlier process of this run started are read from its events, so their ids are not reused.
  const subagentRunner = new SubagentRunner(ctx, session, request.projectName, { loadEvents: (id) => getEventStore().list(id, 0), resuming: options.resumed === true });
  ctx.spawnSubagent = (subRequest) => subagentRunner.spawn(subRequest);
  // A saved workflow runs its steps through this run's helper runner, and the run ends here: no model loop follows.
  if (options.workflow) {
    await takeRunSnapshot(root, runId, prompt, emitRuntime);
    await runWorkflowForChat(options.workflow, {
      projectRoot: root,
      runsDir: workflowRunsDir(root),
      sessionId: ctx.sessionId,
      model: request.model,
      spawn: (subRequest) => subagentRunner.spawn(subRequest),
      emitRuntime,
      emit,
      signal,
    });
    return;
  }
  // A goal, an approved plan, a schedule and a run that goes on by itself all have work to do. For the rest, the words are asked about.
  if (!goal && !buildPlanPath && !request.unattended && !ctx.goesOnByItself) {
    const said = saidOf([...request.messages.slice(0, -1), { role: 'user' as const, content: prompt }]);
    ctx.changeJudge = changeJudge(session, said, signal, (usage) => ctx.spendMeter?.record(usage));
  }
  ctx.planBuildList = (started) => planBuildList(session, { root: ctx.root, request: ctx.userRequest ?? '', started, read: ctx.readFiles }, signal, (usage) => ctx.spendMeter?.record(usage));
  ctx.persistWorkGraph = async (packages) => {
    const graph = { runId, packages, createdAt: Date.now() };
    const persisted = await host.coworking.persistGraph(coworkingRun, graph);
    await emitRuntime('coworking.workgraph.persisted', {
      runId,
      graphId: persisted.id,
      packageCount: persisted.packages.length,
    });
    const worker = new RunWorker();
    const kept: string[] = [];
    const results = await worker.drain(runId, {
      executePackage: async (pkg) => {
        const tree =
          pkg.role === 'implementer'
            ? addWorktree(root, pkg.id)
            : { ok: false, path: root, output: '' };
        // An implementer never writes the person's own folder: without its worktree it does not run, and the planner is told why.
        if (pkg.role === 'implementer' && !tree.ok) {
          return {
            role: pkg.role,
            success: false,
            toolCalls: 0,
            summary: `Could not make its own worktree, so it did not run and the project folder was not touched: ${tree.output.split('\n')[0]?.slice(0, 160) || 'git refused it'}`,
          };
        }
        const branch = `codoptic/${runId.replace(/[^\w-]+/g, '-')}-${pkg.id}`;
        try {
          return await subagentRunner.spawn({
            role: pkg.role,
            task: pkg.task,
            readOnly: pkg.readOnly,
            // The package's own files bound the writes, and an implementer works in its worktree (audit M-05, M-06).
            // A package with no governed ownership owns nothing: it fails closed (audit M-05).
            ownership: persisted.packages.find((governed) => governed.id === pkg.id)?.ownership ?? { allowedPaths: [], forbiddenPaths: [] },
            root: tree.ok ? tree.path : undefined,
          });
        } finally {
          // What it wrote is saved on a branch before the folder goes, also when it failed or was stopped.
          if (tree.ok) {
            const saved = handOffWorktree(root, pkg.id, branch, `Package ${pkg.id}: ${pkg.task.split('\n')[0] ?? ''}`);
            if (saved.branch) kept.push(`${pkg.id}: ${saved.files.length} file(s) on branch ${saved.branch}. To bring them in: git merge ${saved.branch}`);
            else if (saved.problem) kept.push(`${pkg.id}: its changes could not be saved on a branch. ${saved.problem}`);
          }
        }
      },
    });
    return [`Persisted ${persisted.packages.length} package(s); worker completed ${results.length}.`, ...kept].join('\n');
  };
  // MCP servers are not offered until a real transport exists (a repo's mcp.json is untrusted).
  // Code mode leaves loopOptions.tools unset: each turn offers the lean core set plus loaded tools.
  // A whole-tree snapshot of the project before this prompt runs, so a rewind also undoes what the shell changes.
  // It never delays the run for long, and a project too large to snapshot just runs without one.
  await takeRunSnapshot(root, runId, prompt, emitRuntime);
  recordRewindSnapshot({
    id: `rewind:${runId}:start`,
    runId,
    createdAt: Date.now(),
    files: Object.fromEntries(context.files.slice(0, 12).map((file) => [file.path, file.content])),
    conversationDigest: prompt.slice(0, 400),
  });
  const delegationReport = {
    plan: { required: false, reasons: [], tasks: [] },
    results: [],
    reconciled: true,
  } as DelegationReport;
  await host.coworking.transition(
    runId,
    'executing',
    'Parent agent owns writes; model-authored packages drain via worker.',
  );
  await emitRuntime('coworking.phase.changed', { runId, phase: 'executing' });
  if (env?.test && !validationCommands.some((command) => command.kind === 'test')) {
    validationCommands.push({
      kind: 'test',
      command: env.test.split(' ')[0] ?? 'npm',
      args: env.test.split(' ').slice(1),
      reason: 'environment.json test contract',
      timeoutMs: 180_000,
    });
  }

  const executor = new ToolExecutor(ctx.registry, ctx.permission);
  const outside = request.agent ? await openOutside(executor, request, root) : null;
  const loop = outside ?? new CodeAgentLoop(executor);
  holder.changes = () => Array.from(ledger.entries()).map(([path, entry]) => ({ path, beforeContent: entry.beforeContent, existedBefore: entry.existedBefore }));
  holder.readWorktree = () => ctx.worktreeId;
  holder.readExtraDirs = () => ctx.extraDirs;
  const settleWorktree = () => {
    const note = finishEnteredWorktree(ctx);
    if (note) loop.appendNote(note);
  };
  // Helper test scripts must sit inside the project to import it; they are removed when the run ends.
  holder.cleanup = async () => {
    // The run has ended: its background helpers stop with it.
    subagentRunner.dispose();
    await outside?.close();
    if (request.sessionId && !outside) await noteSessionAgent(request.sessionId, 'codoptic').catch(() => undefined);
    await removeRunTestScripts(root, runId);
    await removeScratchFiles(root, ctx.scratchFiles ?? []);
    await runMcp.manager.close();
  };
  const mcpNames = runMcp.manager.toolSpecs().map((spec) => spec.name).filter((name) => appRun.visible(name));
  const preloaded = preloadedMcpNames(mcpNames);
  // The tools the person's request names are offered from the start (V5_E point 1): "add these rows to my Google Sheet" gets the Sheets tools.
  const latestRequest = String([...request.messages].reverse().find((message) => message.role === 'user')?.content ?? '');
  const named = requestedMcpNames(runMcp.manager.toolSpecs().filter((spec) => appRun.visible(spec.name)), latestRequest, catalogueWords(CATALOGUE));
  const loadedNow = [...preloaded, ...named];
  const deferredNow = mcpNames.filter((name) => !loadedNow.includes(name));
  // A browser or Mac apps the person set up are offered from the start: a model that has to guess such a tool guesses its inputs too.
  const browsers = readBrowserSettings();
  const own = [...(browsers.connected.length || browsers.safari ? ['user_browser'] : []), ...(isMacControlOn() ? ['computer'] : [])];
  ctx.loadedTools = withToolSearch(new Set([...(ctx.loadedTools ?? []), ...own, ...loadedNow]), deferredNow);
  const systemPrompt = buildCodeSystemPrompt(
    request.projectName,
    instructionPaths(loadedInstructions),
    request.autonomy,
    'code',
    loadedInstructions.some((item) => item.trusted === true),
    diskSkills,
    deferredNow,
    agentIndexLines(customAgents),
  );
  // A server that needs sign-in is named to the model, so it does not take the server for an empty one. The app writes these lines;
  // a server's own failure text is left to the framed tool-search output, where it is marked as data.
  // A configuration file the app could not read (an invalid entry, a refused plugin) is named the same way, so the model knows why a
  // server is missing (audit F10). These lines are the app's own words, not a server's.
  const offlineNotes = [...runMcp.manager.signInNotices(), ...runMcp.findings.map((finding) => `Configuration not used: ${finding.replace(/\s+/g, ' ').slice(0, 200)}`)];
  const extraNote = extraDirNote(ctx.extraDirs ?? []);
  const schemaNote = request.jsonSchema ? jsonSchemaNote(request.jsonSchema) : '';
  // Google and Microsoft 365 are named with their apps, as the Plugins-page apps are (V5_E point 1).
  const builtinSpecs = runMcp.servers.filter((server): server is Extract<typeof server, { transport: 'builtin' }> => server.transport === 'builtin');
  // A built-in server whose making-files switch is off says so where the agent looks for its tools (tool_search), not only in the instructions.
  for (const spec of builtinSpecs) {
    const note = filesNote(spec);
    if (note) runMcp.manager.noteApp(note);
  }
  // The tools this request names are loaded already: say so, so the model uses them before it searches the files (V5_E point 1).
  const namedLine = named.length ? `Loaded for this request: ${named.map((name) => name.replace(/^mcp__[^_]+__/, '')).join(', ')}. When the request is about what the person keeps in that app, use them. When it is about this project's code, work in the files.` : '';
  const systemPromptWithMcp = [systemPrompt, extraNote, schemaNote, connectedAppsLine(appRun.connected(), builtinSpecs), namedLine, offlineNotes.length ? `MCP servers that offer no tools in this run, or need attention before the next run (a sign-in that is about to end), and why:\n${offlineNotes.map((line) => `- ${line}`).join('\n')}` : ''].filter(Boolean).join('\n\n');
  // A terminal or editor client sends one message per request and says it continues the session: it is no rewind, so no count
  // is checked, and the saved count goes up by one (holder.savedCount, which the save at the end of the run uses).
  const continues = request.continuesSession === true && !options.resumed && !request.wakes;
  const priorThread = request.sessionId
    ? await loadSessionThread(
        request.sessionId,
        root,
        // A goal restarted by the server sends the brief it started from, not the person's conversation: it is never a
        // rewind, and counting it as one deleted the thread the run had built up. A wake sends the page's transcript with
        // its wake note added, so its count stays level with the last run's and would look like a rewind too.
        options.resumed || request.wakes || continues ? undefined : request.messages.filter((message) => message.role === 'user').length,
      ).catch(() => null)
    : null;
  if (continues) holder.savedCount = (priorThread?.userMessageCount ?? 0) + 1;
  holder.turnsBefore = priorThread?.turns ?? 0;
  holder.turnMarks = priorThread?.turnMarks ?? [];
  // Set once the prior thread is loaded: a failure before that must not save an empty thread over it.
  holder.loop = loop;
  if (priorThread) {
    // Same conversation: keep everything the model already read, said and did, refresh the system
    // contract (autonomy may have changed), and add the new message as the next user turn.
    loop.importThread(priorThread.messages);
    // The current memory replaces the copy the conversation kept, once; the new message comes after it.
    loop.setMemoryBlock(formatMemoryContext(memoryContext));
    if (request.sessionId) await updateMission(root, request.sessionId, (mission) => noteMission(mission, prompt, options.resumed === true));
    loop.replaceSystemPrompt(systemPromptWithMcp);
    // A run that paused to ask had already changed files; this run owns them now, so they are
    // reported and checked with its own changes (the before-state is the one from before the pause).
    if (priorThread.worktreeId) resumeEnteredWorktree(ctx, priorThread.worktreeId);
    ctx.extraDirs = mergeExtraDirs(mergeExtraDirs(ctx.extraDirs, priorThread.extraDirs), request.extraDirs);
    const added = extraDirNote(ctx.extraDirs ?? []);
    if (added && !systemPromptWithMcp.includes(added)) loop.replaceSystemPrompt(`${systemPromptWithMcp}\n\n${added}`);
    await refreshRunSkills(ctx, loadedInstructions);
    await restorePendingChanges(ledger, ctx.root, priorThread.pendingChanges);
    loop.appendUserMessage(
      outside ? prompt + appNoteOf(request) : `${prompt}${NEWEST_NOTE}${skillHint(prompt, ctx.diskSkills ?? diskSkills)}${appNoteOf(request)}`,
    );
    recordTurnMark(holder, loop, options.resumed, holder.savedCount ?? request.messages.filter((message) => message.role === 'user').length, runId);
    await emitRuntime('plan.updated', {
      phase: 'conversation_resumed',
      restoredMessages: priorThread.messages.length,
      turns: priorThread.turns,
    });
  } else {
    if (request.sessionId) await updateMission(root, request.sessionId, (mission) => noteMission(mission, prompt, options.resumed === true));
    loop.seed(
      systemPromptWithMcp,
      outside ? prompt + appNoteOf(request) : await buildCodeSeedMessage(
        root,
        prompt,
        context,
        validationCommands.map((command) => ({
          command: command.command,
          args: command.args,
          reason: command.reason,
        })),
        sufficiency,
        request.model,
        memoryContext,
        delegationReport,
        contextLedger.summarize(),
        request.autonomy,
      ) + skillHint(prompt, ctx.diskSkills ?? diskSkills) + appNoteOf(request),
      prompt,
    );
    // The mark is taken before the memory is added: the person's message must be the last one when it is recorded.
    recordTurnMark(holder, loop, options.resumed, holder.savedCount ?? request.messages.filter((message) => message.role === 'user').length, runId);
    loop.setMemoryBlock(formatMemoryContext(memoryContext));
  }
  // The pictures the person attached to this message (checked against the model by the runtime before this point).
  loop.attachUserImages(request.images ?? []);

  // A goal starts from its facts: the documentation it depends on and the list its result is checked against. A goal that goes on
  // already has both in its conversation.
  if (goal) ctx.goalEvidence = await GoalEvidence.open(goal, ledger);
  else if (request.sessionId && request.autonomy !== 'suggest_only' && options.adoptGoal) ctx.beforeGoal = GoalEvidence.unkept();
  // Work that turns out to need many rounds becomes a goal while it runs. The driver takes over when the loop next stops.
  if (!goal && request.sessionId && request.autonomy !== 'suggest_only' && options.adoptGoal) {
    ctx.startMission = async (condition, doneWhen) => {
      const started = await options.adoptGoal!(condition);
      if (!started) return 'A mission could not be started here. Do the work as it is.';
      goal = started;
      ctx.startMission = undefined;
      ctx.approvalTimeoutMs = goalApprovalTimeoutMs();
      ctx.goalEvidence = await GoalEvidence.open(started, ledger, ctx.beforeGoal);
      ctx.mission = await Mission.open(ctx, started, { session, prompt, signal, doneWhen });
      await startMissionJournal(ctx);
      return `The mission has started and this run goes on until all of it is shown. ${MISSION_JOURNAL}\n\nIts document:\n\n${await ctx.mission.text()}`;
    };
  }
  if (request.autonomy !== 'suggest_only') ctx.checkAhead = new CheckAhead(ctx, { session, prompt, signal });
  if (goal?.points) ctx.agreedPoints = goal.points;
  else if (goal && !goal.usedMs && request.autonomy !== 'suggest_only' && !options.resumed) {
    const brief = await prepareBrief(ctx, { session, prompt, condition: goal.condition, signal });
    if (brief) {
      ctx.agreedPoints = brief.points;
      loop.appendNote(brief.text);
      await updateGoal(goal.sessionId, (record) => { if (record.runId === runId) record.points = brief.points; }).catch(() => undefined);
    }
  }

  if (goal && request.autonomy !== 'suggest_only') {
    const fresh = !goal.mission;
    ctx.mission = await Mission.open(ctx, goal, { session, prompt, signal });
    await startMissionJournal(ctx);
    if (fresh) loop.appendNote(`The mission document of this goal, written before the work begins. Codoptic keeps it up to date and runs its checks after each round; add to it with the mission tool. ${MISSION_JOURNAL}\n\n${await ctx.mission.text()}`);
  }

  // A goal needs edits to land: when each one waits for the person, the condition cannot hold before they answer.
  // An ordinary or waking run waits out a provider that cannot answer, as a goal does, and says so once; a scheduled run has its own tries.
  const waitOut = (): Promise<CodeAgentLoopResult> => throughOutages(() => loop.run(ctx, loopOptions), () => loop.run(ctx, loopOptions), (): CodeAgentLoopResult => ({ completed: false, success: false, summary: 'Run stopped.', stopReason: 'aborted' }), ctx, {
    signal,
    onlyOutages: true,
    tellAfterMin: 0,
    longAfterMin: Number.POSITIVE_INFINITY,
    lastReplyAt: () => loop.lastReplyAt,
    tellLong: async (note) => void (await (await import('@/lib/alerts/service')).alertPerson(runId, note)),
  });
  let loopResult = goal && request.autonomy !== 'suggest_only'
    ? await driveToGoal({ goal, loop, ctx, options: loopOptions, session, prompt, signal, newBudget, tellStuck: async (id, note) => (await import('@/lib/alerts/service')).alertNoProgress(id, note) })
    : request.unattended ? await loop.run(ctx, loopOptions) : await waitOut();
  // Figures in a made document that the person never gave: one plain line ends the answer.
  const openFigures = unsourcedLine(ctx.unsourced, loopResult.summary);
  if (openFigures) loopResult = { ...loopResult, summary: [loopResult.summary.trim(), openFigures].filter(Boolean).join('\n\n') };
  // Assigned by the mission tool while the loop ran, which the compiler does not see.
  let adopted = goal as GoalRecord | undefined;
  // Long ordinary work becomes a mission even when the model never called start, including research that changed no files.
  // A short successful edit stays ordinary, so a one-file change does not wait on a judge.
  if (!options.goal && !adopted && request.sessionId && request.autonomy !== 'suggest_only' && options.adoptGoal && loopOptions.budget.turnsUsed >= LONG_WORK_TURNS) {
    const started = await options.adoptGoal(clipGoal(prompt) || prompt);
    if (started) {
      goal = started;
      adopted = started;
      ctx.startMission = undefined;
      ctx.approvalTimeoutMs = goalApprovalTimeoutMs();
      ctx.goalEvidence = await GoalEvidence.open(started, ledger, ctx.beforeGoal);
      ctx.mission = await Mission.open(ctx, started, { session, prompt, signal });
      await startMissionJournal(ctx);
      loop.appendNote(`This work ran long enough to become a mission. Codoptic keeps going until the mission is shown. ${MISSION_JOURNAL}\n\n${await ctx.mission.text()}`);
    }
  }
  if (!options.goal && adopted) {
    loopResult = await driveToGoal({ goal: (await loadGoal(adopted.sessionId)) ?? adopted, first: loopResult, loop, ctx, options: loopOptions, session, prompt, signal, newBudget, tellStuck: async (id, note) => (await import('@/lib/alerts/service')).alertNoProgress(id, note) });
  }
  takeFinishRequest(runId);
  await ctx.goalEvidence?.saved();
  // A run that made all the changes its caller allowed is not finished: it waits for a message to go on.
  if (loopResult.stopReason === 'turns_exhausted' && !goal && request.sessionId && !signal?.aborted) {
    await updateRun(request.sessionId, (record) => {
      if (record.runId !== runId || record.status !== 'active') return;
      closeRunTime(record);
      record.status = 'waiting';
      record.note = 'The run made all the changes it was allowed before it finished. Send a message to go on.';
    }).catch(() => undefined);
  }
  // A token budget or a plan's allowance is used up, or the other agent could not begin: what it did is kept as it is, and the next message goes on.
  if (loopResult.stopReason === 'budget_used' || (outside && !loopResult.completed && loopResult.stopReason === 'provider_end' && !ledger.size)) {
    const changed = Array.from(ledger.keys());
    holder.pendingChanges = holder.changes?.();
    if (request.sessionId && !goal) {
      await updateRun(request.sessionId, (record) => {
        if (record.runId !== runId || record.status !== 'active') return;
        closeRunTime(record);
        record.status = 'waiting';
        record.note = loopResult.summary.slice(0, 400);
      }).catch(() => undefined);
    }
    await streamAnswer(loopResult.summary, emit, emitRuntime);
    await emitRuntime('run.completed', { status: 'needs_review', phase: 'needs_review', summary: loopResult.summary, filesChanged: changed, ...(loopResult.followUps ? { followUps: loopResult.followUps } : {}) });
    emit({ type: 'agent_done', summary: loopResult.summary, filesChanged: changed, ...(loopResult.followUps ? { followUps: loopResult.followUps } : {}) });
    return;
  }
  // Asked to stop after its step: no checks or repairs start now. What it did is kept, with a point to rewind to.
  if (loopResult.stopReason === 'user_finish') {
    await streamAnswer(loopResult.summary, emit, emitRuntime);
    await finishCancelled(ctx, emit, emitRuntime, signal);
    settleWorktree();
    return;
  }

  // The model asked the user (ask_clarifying_questions): pause here. The thread is saved when this run
  // ends, and the answer arrives as the next message in the same conversation.
  if (loopResult.stopReason === 'awaiting_user' && ctx.planClarification?.questions.length) {
    const changed = Array.from(ledger.keys());
    holder.pendingChanges = holder.changes?.();
    await emit({ type: 'clarifying_questions_created', questions: ctx.planClarification.questions });
    await emitRuntime('plan.updated', { phase: 'awaiting_clarification' });
    const answer = 'Pick an answer below (or type your own) and I will carry on from here.';
    await streamAnswer(answer, emit, emitRuntime);
    await emitRuntime('run.completed', { status: 'awaiting_review', phase: 'awaiting_clarification', filesChanged: changed });
    emit({ type: 'agent_done', summary: answer, filesChanged: changed });
    return;
  }

  // Waiting for a time or an event (wait_for): the run ends here with its work as it is, and the same conversation is woken later.
  if (loopResult.stopReason === 'asleep') {
    const changed = Array.from(ledger.keys());
    holder.pendingChanges = holder.changes?.();
    await streamAnswer(loopResult.summary, emit, emitRuntime);
    await emitRuntime('run.completed', { status: 'asleep', summary: loopResult.summary, filesChanged: changed });
    emit({ type: 'agent_done', summary: loopResult.summary, filesChanged: changed });
    return;
  }

  // The model finished cleanly without touching files: a question answered, or nothing to change.
  // Claude Code-style: trust that, show the model's answer in full, and do not push it back into
  // "recall more files" loops or report it as a failed implementation.
  // A reply that ends with text and no tool call is the answer, as in Claude Code.
  const answeredWithoutEdits = () =>
    (loopResult.completed || (loopResult.stopReason === 'provider_end' && Boolean(loopResult.summary.trim()))) &&
    loopResult.success !== false &&
    ctx.editFailures.size === 0 &&
    ledger.size === 0 &&
    ctx.proposedFiles.size === 0;
  const MAX_CONTEXT_RECALL_ESCALATIONS = 2;
  for (let attempt = 0; attempt < MAX_CONTEXT_RECALL_ESCALATIONS; attempt += 1) {
    if (answeredWithoutEdits()) break;
    if (
      ledger.size > 0 ||
      ctx.proposedFiles.size > 0 ||
      (ctx.createdDirectories?.size ?? 0) > 0 ||
      sufficiency.status === 'ready'
    )
      break;
    if (loopOptions.budget.turnsExhausted()) break;
    loopResult = await loop.continueWith(buildRecallDirective(sufficiency), ctx, loopOptions);
  }

  // Motivation vs Logic: models surrender after recoverable edit_file diagnostics. Escalate back into
  // the live thread when nothing was applied/proposed but unresolved edit failures remain.
  const MAX_EDIT_ESCALATIONS = 3;
  for (let attempt = 0; attempt < MAX_EDIT_ESCALATIONS; attempt += 1) {
    if (loopResult.success !== false) break;
    if (ledger.size > 0 || ctx.proposedFiles.size > 0 || (ctx.createdDirectories?.size ?? 0) > 0)
      break;
    if (ctx.editFailures.size === 0) break;
    if (loopOptions.budget.turnsExhausted() || loopOptions.budget.mutationBudgetExhausted()) break;
    loopResult = await loop.continueWith(buildEditEscalationDirective(ctx), ctx, loopOptions);
  }

  if (loopResult.stopReason === 'aborted' || signal?.aborted) {
    await finishCancelled(ctx, emit, emitRuntime, signal);
    settleWorktree();
    return;
  }

  // Confirm mode (suggest_only): the loop proposed diffs but wrote nothing. Surface them for
  // accept/reject instead of validating/fixing unchanged code or reporting an autonomy failure.
  if (ledger.size === 0 && ctx.proposedFiles.size > 0) {
    const proposed = Array.from(ctx.proposedFiles);
    await host.coworking.persistLedger(runId, contextLedger);
    await emitRuntime('coworking.ledger.persisted', {
      runId,
      entries: contextLedger.list().length,
    });
    await emitRuntime('plan.updated', { phase: 'awaiting_diff_confirmation' });
    // Pre-validation diff confirmation gate (Confirm mode): surface the full proposed
    // change set so the user reviews every change before accepting + validating. We persist
    // a pending-validation record keyed off the proposed before/after so that, once the user
    // accepts the patches (written to disk via /patches), POST /runs/validate can run the
    // detected validation/repair phase against the now-applied workspace.
    const proposalEntries = Array.from(ctx.proposedLedger.entries()).map(([filePath, entry]) => ({
      path: filePath,
      beforeContent: entry.beforeContent,
      afterContent: entry.afterContent,
      deleted: false,
      existedBefore: entry.existedBefore,
    }));
    const diffReport = await buildAggregatedDiff(ctx.root, proposalEntries);
    await savePendingValidation({
      runId,
      sessionId: request.sessionId,
      projectRoot: ctx.root,
      projectName: request.projectName,
      prompt,
      instructionPaths: instructionPaths(loadedInstructions),
      isGit: diffReport.isGit,
      unifiedDiff: diffReport.unifiedDiff,
      createdAt: Date.now(),
      proposed: true,
      files: proposalEntries.map((entry) => ({
        path: entry.path,
        beforeContent: entry.beforeContent,
        afterContent: entry.afterContent,
        deleted: false,
        existedBefore: entry.existedBefore,
      })),
    });
    const proposalText = agentMessageText(loopResult.summary);
    const proposalSummary = [
      `Proposed ${proposed.length} change(s) to ${request.projectName}. Review the full diff, accept the patches, then confirm to run validation.`,
      diffReport.isGit
        ? '(diff source: git)'
        : '(diff source: in-memory change ledger — no git repo detected)',
      '',
      proposalText,
    ]
      .filter((line) => line !== undefined && line !== '')
      .join('\n');
    emit({
      type: 'diff_confirmation_required',
      runId,
      sessionId: request.sessionId,
      awaitingConfirmation: true,
      filesChanged: proposed,
      files: diffReport.files,
      unifiedDiff: diffReport.unifiedDiff,
      isGit: diffReport.isGit,
      summary: proposalSummary,
    });
    const proposalAnswer = buildCodeProposalResponse(
      request.projectName,
      proposed,
      proposalText,
    );
    await streamAnswer(proposalAnswer, emit, emitRuntime);
    await emitRuntime('run.completed', {
      status: 'awaiting_review',
      phase: 'awaiting_diff_confirmation',
      filesChanged: proposed,
    });
    emit({ type: 'agent_done', summary: proposalAnswer, filesChanged: proposed });
    return;
  }

  if (ledger.size === 0 && (ctx.createdDirectories?.size ?? 0) > 0) {
    const directoriesChanged = Array.from(ctx.createdDirectories ?? []);
    const answer =
      agentMessageText(loopResult.summary) ||
      `Created ${directoriesChanged.length} director${directoriesChanged.length === 1 ? 'y' : 'ies'}.`;
    await host.coworking.persistLedger(runId, contextLedger);
    await emitRuntime('coworking.ledger.persisted', {
      runId,
      entries: contextLedger.list().length,
    });
    await streamAnswer(answer, emit, emitRuntime);
    await emitRuntime('run.completed', {
      status: 'verified',
      phase: 'verified',
      filesChanged: directoriesChanged,
    });
    emit({ type: 'agent_done', summary: answer, filesChanged: directoriesChanged });
    settleWorktree();
    return;
  }

  if (ledger.size === 0 && answeredWithoutEdits()) {
    const answer = agentMessageText(loopResult.summary) || 'Done; no files needed changing.';
    contextLedger.add({ kind: 'decision', summary: 'answered without file changes', status: 'passed' });
    await host.coworking.persistLedger(runId, contextLedger);
    await streamAnswer(answer, emit, emitRuntime);
    await emitRuntime('run.completed', { status: 'verified', phase: 'answered', filesChanged: [] });
    emit({ type: 'agent_done', summary: answer, filesChanged: [] });
    settleWorktree();
    return;
  }

  if (ledger.size === 0) {
    const answer =
      agentMessageText(loopResult.summary) || 'No files were changed.';
    // The evidence-sufficiency checks ("context graph confidence is low") are retrieval heuristics
    // for the runtime, not blockers a user can act on; they stay in the run details. The model's
    // own summary states any real blocker.
    contextLedger.markContinuation(
      'Code mode stopped without concrete changes after recall/repair gates.',
      [],
    );
    await host.coworking.transition(
      runId,
      'blocked',
      'Code mode stopped without concrete changes.',
      [answer],
    );
    await host.coworking.persistLedger(runId, contextLedger);
    await emitRuntime('coworking.phase.changed', { runId, phase: 'blocked', blockers: [answer] });
    await streamAnswer(answer, emit, emitRuntime);
    await emitRuntime('run.completed', {
      status: 'needs_review',
      phase: 'needs_review',
      filesChanged: [],
    });
    emit({
      type: 'validation_result',
      id: `validation:${runId}:no_changes`,
      command: 'v3.2 implementation gate',
      status: 'failed',
      output: 'Code mode produced no applied files after recall/repair gates.',
    });
    emit({ type: 'agent_done', summary: answer, filesChanged: [] });
    settleWorktree();
    return;
  }

  // Surface the FULL aggregated diff of every applied change before validation starts. In the
  // default auto-safe Code path this is an informational review event, not a terminal pause: the
  // runtime continues into validation/repair and only completes after supervisor reconciliation.
  // Review-gated autonomy still persists the pending record and pauses for /runs/validate.
  const diffReport = await buildAggregatedDiff(
    ctx.root,
    Array.from(ctx.ledger.entries()).map(([filePath, entry]) => ({
      path: filePath,
      beforeContent: entry.beforeContent,
      afterContent: entry.afterContent,
      deleted: entry.deleted,
    })),
  );
  const filesChanged = Array.from(ctx.ledger.keys());
  const editHooks = new HookRunner().runAll(ctx, filesChanged);
  for (const hook of editHooks) {
    contextLedger.add({
      kind: 'decision',
      summary: `${hook.hook}: ${hook.summary}`,
      status:
        hook.status === 'passed' ? 'passed' : hook.status === 'blocked' ? 'failed' : 'skipped',
    });
    await emitRuntime('coworking.hook.completed', hook);
  }
  await host.coworking.persistLedger(runId, contextLedger);
  await emitRuntime('coworking.ledger.persisted', { runId, entries: contextLedger.list().length });
  await emitRuntime('plan.updated', { phase: 'diff_review_emitted' });
  const gateText = agentMessageText(loopResult.summary);
  const reviewSummary = [
    `Applied ${filesChanged.length} change(s) to ${request.projectName}. Review event emitted; validation is running now.`,
    diffReport.isGit
      ? '(diff source: git)'
      : '(diff source: in-memory change ledger — no git repo detected)',
    '',
    gateText,
    '',
    'Files changed:',
    ...filesChanged.map((file) => `- ${file}`),
  ]
    .filter((line) => line !== undefined)
    .join('\n');
  emit({
    type: 'diff_confirmation_required',
    runId,
    sessionId: request.sessionId,
    awaitingConfirmation: request.autonomy === 'approval_required',
    filesChanged,
    files: diffReport.files,
    unifiedDiff: diffReport.unifiedDiff,
    isGit: diffReport.isGit,
    summary: reviewSummary,
  });
  if (request.autonomy === 'approval_required') {
    await savePendingValidation({
      runId,
      sessionId: request.sessionId,
      projectRoot: ctx.root,
      projectName: request.projectName,
      prompt,
      instructionPaths: instructionPaths(loadedInstructions),
      isGit: diffReport.isGit,
      unifiedDiff: diffReport.unifiedDiff,
      createdAt: Date.now(),
      files: Array.from(ctx.ledger.entries()).map(([filePath, entry]) => ({
        path: filePath,
        beforeContent: entry.beforeContent,
        afterContent: entry.afterContent,
        deleted: entry.deleted,
        existedBefore: entry.existedBefore,
        ...(entry.sha256 ? { sha256: entry.sha256 } : {}),
      })),
    });
    await emitRuntime('plan.updated', { phase: 'awaiting_diff_confirmation' });
    const gateSummary = reviewSummary.replace(
      'Review event emitted; validation is running now.',
      'Review the full diff below and confirm to run validation.',
    );
    await streamAnswer(gateSummary, emit, emitRuntime);
    await emitRuntime('run.completed', {
      status: 'awaiting_review',
      phase: 'awaiting_diff_confirmation',
      filesChanged,
    });
    emit({ type: 'agent_done', summary: gateSummary, filesChanged });
    return;
  }

  await runValidationPhase(host, {
    projectName: request.projectName,
    root: ctx.root,
    prompt,
    runId,
    todos,
    validationCommands: await host.validation.detectValidationCommands(ctx.root, filesChanged),
    ctx,
    loop,
    loopOptions,
    subagentRunner,
    delegationReport,
    loopSummary: gateText,
    loopOutcome: { success: loopResult.success === true, stopReason: loopResult.stopReason },
    emit,
    emitRuntime,
    signal,
  });
  settleWorktree();
}
