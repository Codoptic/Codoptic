import { DECLINED_REASON } from '../approvalKinds';
import { monitorTool, waitFor } from './tools/waitTool';
import { loopJournalTool } from './loopJournal/tool';
import { tellPersonTool } from './loopJournal/tellPerson';
import { noteRunLine } from './loopJournal/evidence';
import { sleepHint } from './loopJournal/sleepHint';
import { listRunsTool, manageScheduleTool, messageRunTool, readRunTool, startRunTool } from './tools/runsTools';
import { neverAsks } from './fullAccess';
import { runNotificationHooks, runPermissionDeniedHooks, runPermissionRequestHooks } from './userHooks';
import { finishRequested } from './finishRequest';
import { existsSync } from 'node:fs';
import { lspQuery } from './tools/lspTools';
import { ToolDeadlineError, whilePersonDecides, withToolDeadline } from './toolDeadline';
import { runMakeDocumentCode, runReadDocument } from './tools/documentTools';
import { evaluateRules, isRuleOfferable, loadRules, ruleScope, suggestRuleFor } from './permissionRules';
import { CODE_CORE_TOOL_NAMES, CODE_MODE_TOOL_SPECS, isLoadableTool } from './tools/specs';
import { type ToolCall } from '@/lib/agent/providers';
import {
  executeResearchWeb,
  FREE_ROUTER_TOOL_NAMES,
  executeFreeRouterTool,
  type FreeRouterToolHost,
} from './freeRouterTools';
import { type AutonomyLevel } from '@/lib/code-space/domain';
import { ToolRegistry, createDefaultToolRegistry } from './toolRegistry';
import { PermissionManager } from './permissionManager';
import { mcpRegistryTool } from './mcp/registryTool';
import {
  formatAutonomyBlockedToolMessage,
  isAutonomyPolicyFailureRecoverable,
} from './autonomyPolicy';
import { writeAgentArtifact } from '@/lib/code-space/agent/artifacts';
import { CodeAgentContext, ToolExecutionResult } from './tools/context';
import { beginCall, endCall, noteConversationChanges, noteOutsideChanges, soleCall } from './conversationRecord';
import { isRecognisedCheckCommand } from './checkCommands';
import { mergeExtraDirs } from './extraDirs';
import { loadExtraDirs } from './sessionExtraDirs';
import { str } from './tools/shared';
import {
  dependencyTrace,
  git,
  gitBlame,
  gitLog,
  gitShow,
  worktreeList,
  knowledgeGraphTool,
  grepArtifactTool,
  harnessContext,
  listFiles,
  readArtifact,
  readFile,
  readLints,
  repoMap,
  runValidationMatrix,
  scanCodeQuality,
  searchText,
  globFiles,
} from './tools/readTools';
import { listMemories, proposeMemoryUpdate, readMemory } from './tools/memoryTools';
import { searchSessionsTool } from './tools/sessionSearchTool';
import { missionTool, recordDecision } from './tools/missionTools';
import { compileDiagram } from './tools/diagramTools';
import { reverseCompare, reverseFieldRefusal, reverseInspect, reverseNative, reverseOpen, reverseRead, reverseSpec, reverseTrace } from './tools/reverseTools';
import { recordVerdict } from './tools/verdictTools';
import { reportFindings, ruleOnFindings } from './tools/reviewTools';
import { holdsRunSlot, releaseRunSlot, runsWaitingForSlot, tryReserveRunSlot, waitForRunSlot } from './runCapacity';
import { createDirectory, createFiles, editFile, editNotebook, mayHandToWriters, restoreCheckpoint } from './tools/editTools';
import {
  runCommand,
  jobOutput,
  jobList,
  jobKill,
  terminalClose,
  terminalRead,
  terminalSignal,
  terminalStart,
  terminalWait,
  terminalWrite,
} from './tools/terminalTools';
import {
  browserClick,
  browserClose,
  browserConsole,
  browserEval,
  browserOpen,
  browserScreenshot,
  browserScroll,
  browserType,
} from './tools/browserTools';
import {
  askClarifyingQuestions,
  consultAdvisor,
  proposeWorkGraph,
  messageSubagentTool,
  readSkill,
  spawnSubagentTool,
  stopSubagentTool,
  todoUpdate,
  todoWrite,
  waitSubagentsTool,
  writePlanArtifactTool,
} from './tools/planTools';
import { helperTodoUpdate, helperTodoWriteRefused, teamMessageTool, tellMainTool, todoClaimTool } from './tools/helperTools';
import { computer } from './tools/computerTool';
import { simulatorScreenshot } from './tools/simulatorTool';
import { userBrowser } from './tools/userBrowserTool';
import { declareWork, markRequirement } from './tools/workTools';
import { checkLogs, createPullRequest, gitCommit, mergeBranchTool, mergeStateTool, pullRequestStatus, replyToReview, sessionMove, sessionRename, worktreeCreate, worktreeEnter, worktreeLeave, worktreeRemove } from './tools/vcsTools';
import { invokeMcp, toolSearch } from './tools/integrationTools';
import { signInAfterCall } from './mcp/appNotices';
import { heldByComparison } from './evalHold';
import { suggestApp } from './mcp/suggestApp';
import type { ToolHost } from './tools/host';
import { invalidateRepositoryFileCache } from './repoMap';
import { blockedByMode } from './tools/modePolicy';
import { proposeNumberGoalTool } from '@/lib/improve/cardTool';

export {
  type CheckpointSink,
  type CodeAgentContext,
  type EditFailure,
  type EditFailureCode,
  type LedgerEntry,
  type RecoverableToolFailure,
  type ToolExecutionResult,
} from './tools/context';
export { ASK_MODE_TOOL_SPECS, CODE_MODE_TOOL_SPECS } from './tools/specs';
export { clearEditFailures, recordEditFailures } from './tools/editTools';
export {
  buildEditEscalationDirective,
  createRunRevertCheckpoint,
  formatUnresolvedEditFailures,
} from './tools/shared';
export { matchesGlob } from './tools/readTools';
export { gatedCommandMessage } from './tools/terminalTools';

export const SHELL_ALIASES = new Set([
  'bash',
  'shell',
  'sh',
  'zsh',
  'terminal',
  'exec',
  'execute',
  'cmd',
  'command',
  'run',
  'powershell',
]);

/** The one real tool a mistyped name is close to: the same words in another order, or a letter or two out. Null when unclear. */
export function nearestToolName(name: string, known: readonly string[]): string | null {
  const words = (value: string) => value.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const asked = words(name);
  const sameWords = known.filter((item) => [...words(item)].sort().join(' ') === [...asked].sort().join(' '));
  if (sameWords.length) return sameWords.length === 1 ? sameWords[0]! : null;
  const flat = asked.join('_');
  const close = known.filter((item) => flat.length >= 6 && editDistance(flat, item) <= 2);
  return close.length === 1 ? close[0]! : null;
}

function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length]!;
}

/**
 * Models often send a real name with a wrapper they picked up elsewhere: "functions.read_file", "functions:read_file" or
 * "read_file:0". The wrapper is stripped; the caller still checks that what is left is a real tool.
 */
export function toolNameCandidate(name: string): string {
  return name.trim().replace(/:\d+$/, '').replace(/^(functions|tools?)[.:]/i, '');
}

/**
 * The one tool a slightly wrong name stands for: a namespace prefix ("functions."), a numeric suffix (":0") and letter case
 * taken off, then exactly one of the known tools has the name. Null when none has it, or more than one, so the answer names
 * the suggestions instead of guessing.
 */
export function resolveToolAlias(name: string, known: readonly string[]): string | null {
  const bare = name.trim().replace(/:\d+$/, '').replace(/^[A-Za-z_][\w-]*[.:]/, '').toLowerCase();
  const matches = [...new Set(known)].filter((item) => item.toLowerCase() === bare);
  return matches.length === 1 ? matches[0]! : null;
}

/** Name the tool the model almost certainly meant, instead of telling it only that its guess was wrong. */
export function unknownToolMessage(name: string, known: readonly string[] = []): string {
  const candidate = toolNameCandidate(name);
  if (SHELL_ALIASES.has(candidate.toLowerCase())) {
    return `Unknown tool "${name}". The shell tool is run_command {command: "<a bash command line>"}, e.g. "npm test 2>&1". Read, search and edit files with read_file, search_text, glob and edit_file.`;
  }
  const near = nearestToolName(candidate, known);
  if (near) return `Unknown tool "${name}". Did you mean ${near}? Nothing ran; call it by that name if so.`;
  return `Unknown tool "${name}". Use one of the provided tools (read_file, glob, search_text, edit_file, create_files, run_command), or load_tools for one listed under "More tools".`;
}

/**
 * Calls that wait rather than write. Each one is neither counted as in flight nor brings the record up to disk: ask_clarifying_questions
 * records its questions and returns (the run pauses), and the others wait for or start helpers, whose own calls count for themselves.
 * create_files stays counted: it writes the files it is given, and it runs as a write.
 */
const NOT_WRITING_CALLS = new Set(['ask_clarifying_questions', 'wait_for', 'wait_subagents', 'message_subagent', 'stop_subagent', 'spawn_subagent']);

/** A call counts as writing unless it only reads or only waits. */
function countsAsWriting(name: string): boolean {
  return !READ_ONLY_TOOLS.has(name) && !NOT_WRITING_CALLS.has(name);
}

/**
 * A command that is one recognised test or type check, with no word that makes it rewrite files. Anything else may write: a
 * project's lint script often repairs files as it goes.
 */
function onlyLooks(call: ToolCall): boolean {
  if (call.name !== 'run_command') return false;
  const command = typeof call.input?.command === 'string' ? call.input.command.trim() : '';
  if (!command || /[;&|><`\n]|\$\(/.test(command) || /(?:^|\s)(?:--?(?:fix|write|update|u|w)\b|--updateSnapshot\b|(?:\S*[:-])?(?:fix|format|build|lint|check|eslint|ruff)\b)/i.test(command)) return false;
  return isRecognisedCheckCommand(command);
}

/** Tools that never change the file set, so the cached file list stays valid after them. */
const READ_ONLY_TOOLS = new Set(['compile_diagram', 'read_file', 'list_files', 'glob', 'search_text', 'repo_map', 'dependency_trace', 'lsp', 'read_artifact', 'grep_artifact', 'job_output', 'job_list', 'load_tools', 'run_script']);

const MAX_PATHS_PER_READ = 16;
const MIN_SHARED_READ = 16_000;

/**
 * An on-demand tool called before it was loaded was called without its fields being known. When that fails, the answer gives
 * the fields and the tool is loaded, rather than leaving the model to guess (a study run guessed eight times, live).
 */
function withFields(call: ToolCall, ctx: CodeAgentContext, result: ToolExecutionResult): ToolExecutionResult {
  if (!result.isError || !result.recoverable || ctx.loadedTools?.has(call.name) || !isLoadableTool(call.name)) return result;
  const spec = CODE_MODE_TOOL_SPECS.find((item) => item.name === call.name);
  if (!spec) return result;
  (ctx.loadedTools ??= new Set()).add(call.name);
  return { ...result, content: `${result.content}\n\n${call.name} takes these fields: ${JSON.stringify(spec.inputSchema)}` };
}

/** Code mode: add on-demand tools' schemas to the following turns. */
function loadTools(call: ToolCall, ctx: CodeAgentContext): ToolExecutionResult {
  const names = (Array.isArray(call.input.names) ? call.input.names : [call.input.names])
    .filter((name): name is string => typeof name === 'string')
    // Models also send the list as one string, half quoted: '["reverse_open", reverse_trace]' (live).
    .flatMap((name) => name.match(/[\w.:-]+/g) ?? []);
  const mcpNames = new Set([...(ctx.mcp?.knownToolNames() ?? [])].filter((name) => ctx.appRun?.visible(name) ?? true));
  const loaded = names.filter((name) => isLoadableTool(name, mcpNames));
  const unknown = names.filter((name) => !isLoadableTool(name, mcpNames) && !CODE_CORE_TOOL_NAMES.includes(name));
  ctx.loadedTools ??= new Set();
  for (const name of loaded) ctx.loadedTools.add(name);
  if (!loaded.length) {
    return {
      content: unknown.length ? `No such tool: ${unknown.join(', ')}. Pick names from the "More tools" list.` : 'Those tools are already available.',
      isError: unknown.length > 0,
      recoverable: true,
    };
  }
  return { content: `Loaded ${loaded.join(', ')}; available from your next turn.${unknown.length ? ` Unknown: ${unknown.join(', ')}.` : ''}` };
}

/** Tools whose handler does not call decide, so the executor gates them before dispatch. */
const PRE_DISPATCH_GATED = new Set(['git_commit', 'exit_plan_mode', 'reverse_open', 'reverse_native']);

/** What the person declined in each run. A declined act is refused at once if the same call comes again in that run. */
const declinedActs = new WeakMap<CodeAgentContext, Set<string>>();

/**
 * How often each question lapsed in a run that waits only so long (a goal with nobody there). Nobody answered is not a refusal, so the same
 * question may come once more, but briefly; after that it is declined at once. It is known by its tool and reason, because a model asks again
 * with other words around the same act (`npm install | tail -20`, then `npm install`), and each cost 10 minutes (2 January 2027).
 */
const lapsedAsks = new WeakMap<CodeAgentContext, Map<string, number>>();
const REPEATED_ASK_MS = 60_000;

/**
 * The person wrote while the run works. Their words count like the ones that began it ("don't run anything" holds from here on), and they
 * may have changed their mind, so what they refused before may be put to them once more.
 */
export function personWrote(ctx: CodeAgentContext, texts: readonly string[]): void {
  if (!texts.length) return;
  ctx.personSaid = [...(ctx.personSaid ?? []), ...texts];
  declinedActs.delete(ctx);
  lapsedAsks.delete(ctx);
}

/**
 * Whether a call waits for the person. A check of a document writes nothing, so it does not wait; Plan and Ask still refuse
 * make_document through the mode rules before this is asked.
 */
export function needsApproval(name: string, input: unknown, permission: string): boolean {
  if (permission !== 'approval_required') return false;
  if (name === 'make_document' && (input as { action?: unknown } | null)?.action === 'check') return false;
  return true;
}

export class ToolExecutor implements ToolHost {
  constructor(
    registry: ToolRegistry = createDefaultToolRegistry(),
    private readonly permission = new PermissionManager(),
  ) {
    this.registry = registry;
  }

  readonly registry: ToolRegistry;

  /** Permission gate + artifact store handed to the FreeRouter-backed tools. */
  readonly freeRouterHost: FreeRouterToolHost = {
    gate: async (call, ctx, toolName, reason, options) => {
      const decision = this.decide(toolName, ctx.autonomy);
      if (decision.permission === 'blocked') {
        return {
          refused: ctx.autonomy === 'suggest_only' ? 'mode' : 'needs_approval',
          content: formatAutonomyBlockedToolMessage(toolName, ctx.autonomy, decision.reason),
          isError: true,
          recoverable: isAutonomyPolicyFailureRecoverable(ctx.autonomy, decision.permission),
        };
      }
      // Money always asks, also where the level allows the tool itself without a question.
      if (decision.permission === 'approval_required' || options?.always)
        return (await this.parkApproval(call, ctx, toolName, reason ?? decision.reason, options ?? {})) ?? null;
      return null;
    },
    storeArtifact: async (ctx, kind, content, summary) => {
      const artifact = await writeAgentArtifact({
        projectRoot: ctx.root,
        runId: ctx.runId,
        kind,
        content,
        summary,
      });
      ctx.artifacts.set(artifact.artifactId, artifact);
      return artifact.artifactId;
    },
  };

  /** Execute one tool call against the workspace. Never throws for tool-level failures. */
  async execute(rawCall: ToolCall, ctx: CodeAgentContext): Promise<ToolExecutionResult> {
    // A call that may write is counted while it runs (a helper's too). The outside check judges files only when it is the only one.
    const counted = Boolean(ctx.sessionId) && countsAsWriting(this.repairToolName(rawCall).name);
    const alone = counted ? beginCall(ctx.root, ctx.sessionId) : false;
    try {
      return await this.runCall(rawCall, ctx, alone, counted);
    } finally {
      if (counted) endCall(ctx.root, ctx.sessionId);
    }
  }

  private async runCall(rawCall: ToolCall, ctx: CodeAgentContext, alone: boolean, counted: boolean): Promise<ToolExecutionResult> {
    if (ctx.sessionId) {
      const saved = await loadExtraDirs(ctx.sessionId, ctx.mainRoot ?? ctx.root).catch(() => [] as string[]);
      if (saved.length) ctx.extraDirs = mergeExtraDirs(ctx.extraDirs, saved);
    }
    const call = this.repairToolName(rawCall);
    // B9: a comparison run holds every write here, before any other check (see evalHold.ts).
    const held = heldByComparison(call.name, (name) => ctx.mcp?.readsOnly(name) ?? false);
    if (held) return held;
    // Before a write, when no other call of the conversation runs: a recorded file changed since the conversation last left it is marked.
    if (alone && counted) await noteOutsideChanges(ctx.root, ctx.sessionId).catch(() => {});
    const several = call.name === 'read_file' && Array.isArray(call.input?.paths) ? [...new Set(call.input.paths.filter((path): path is string => typeof path === 'string' && Boolean(path)))] : [];
    if (several.length) return this.readSeveral(call, several, ctx);
    try {
      const declared = this.registry.get(call.name)?.timeoutMs;
      // The project's own allow, ask and deny rules come first. An ask waits for the person before the deadline starts.
      const gate = await this.applyPermissionRules(call, ctx);
      if (gate.result) return gate.result;
      // A create_files call that hands its files to writers runs their whole loops, like spawn_subagent. Cut at 60 s, the
      // call returned while its writer went on, and the main agent wrote the same files beside it (re-bench sysC4).
      const run = () => withToolDeadline(call.name, () => this.executeCall(call, ctx), mayHandToWriters(call, ctx) || call.name === 'run_script' ? undefined : declared);
      // Always a scope of its own: a call made inside another (a script's, a helper's) must not inherit the outer call's allowance.
      const result = await ruleScope.run({ allowed: Boolean(gate.allowed) }, run);
      // A foreground command's exit status is the evidence a loop journal record is checked against (loopJournal/evidence.ts).
      if (call.name === 'run_command' && result.command && !call.input?.background && (ctx.journalId ?? ctx.sessionId)) noteRunLine(ctx.journalId ?? ctx.sessionId, { line: result.command, exitCode: result.exitCode ?? null, output: result.content, stages: result.stages, pipes: result.pipes }, ctx.root);
      if (call.name === 'run_command' && !result.isError && !call.input?.background && !ctx.isSubagent) {
        const hint = sleepHint(ctx.sessionId, str(call.input?.command));
        if (hint) return { ...result, content: `${result.content}${hint}` };
      }
      // Every error reads as a wrong path when the project itself has gone, so the real reason is said.
      if (result.isError && !existsSync(ctx.root)) return { ...result, recoverable: true, content: `The project folder ${ctx.root} is not there any more: it was moved, renamed, or its disk was disconnected. Nothing in it can be read or changed until it is back. Try once more; if it is still gone, finish and tell the person.` };
      return withFields(call, ctx, result);
    } catch (error) {
      if (error instanceof ToolDeadlineError) return { content: error.message, isError: true, recoverable: true };
      throw error;
    } finally {
      // Anything that is not a pure read may have created or removed files (edits, commands, terminals, git).
      if (!READ_ONLY_TOOLS.has(call.name)) invalidateRepositoryFileCache(ctx.root);
      // What this call wrote joins the conversation's record, so a commit later (in any run or helper) knows its own files.
      // A read or a wait writes nothing, so it brings nothing to disk: whatever the person wrote meanwhile stays theirs. A test
      // or type check only looks too: it can run for minutes, and the person may edit one of the files meanwhile.
      if (countsAsWriting(call.name) && ctx.sessionId && soleCall(ctx.root, ctx.sessionId) && onlyLooks(call)) {
        await noteOutsideChanges(ctx.root, ctx.sessionId).catch(() => {});
      } else if (countsAsWriting(call.name)) {
        try { await noteConversationChanges(ctx.root, ctx.sessionId || ctx.runId, ctx.ledger); } catch { /* the record is a guide to commits, never a reason to fail a tool */ }
      }
    }
  }

  /** Runs the real tool a wrong name points at, before permission is decided, so the checks see the real name. */
  private repairToolName(call: ToolCall): ToolCall {
    if (this.registry.get(call.name)) return call;
    const real = resolveToolAlias(call.name, this.registry.list().map((tool) => tool.name));
    return real ? { ...call, name: real } : call;
  }

  /** read_file with `paths`: each file is a call of its own, so permission rules and secret checks see every path. */
  private async readSeveral(call: ToolCall, paths: string[], ctx: CodeAgentContext): Promise<ToolExecutionResult> {
    const { paths: _paths, path: _path, ...range } = call.input;
    const taken = paths.slice(0, MAX_PATHS_PER_READ);
    // One call's worth of text between them, but never so little that a file comes back as a few lines. The cap is set on a
    // view of the context, because other reads of the same turn run beside this one; what reads record goes to the real one.
    ctx.readHashes ??= new Map();
    ctx.surfacedInstructions ??= new Set();
    ctx.nestedRuleTexts ??= new Map();
    const shared = ctx.readOutputCap ? (Object.create(ctx, { readOutputCap: { value: Math.max(MIN_SHARED_READ, Math.floor(ctx.readOutputCap / taken.length)) } }) as CodeAgentContext) : ctx;
    const results = await Promise.all(taken.map((path, index) => this.execute({ ...call, id: `${call.id}.${index + 1}`, input: { ...range, path } }, shared)));
    const left = paths.length - taken.length;
    const failed = results.every((result) => result.isError);
    return {
      content: results.map((result) => result.content).join('\n\n') + (left ? `\n\n[${left} more not read: at most ${MAX_PATHS_PER_READ} files per call]` : ''),
      // One unreadable file does not hide the others; its own text says what went wrong.
      isError: failed,
      recoverable: failed ? true : undefined,
      images: results.flatMap((result) => result.images ?? []),
    };
  }

  /**
   * Permission rules (parity audit). Deny stops the call. Ask makes it ask first, even at full access. Allow only
   * marks the call so the approval the autonomy level would ask for is already given (see `decide`).
   */
  private async applyPermissionRules(call: ToolCall, ctx: CodeAgentContext): Promise<{ result?: ToolExecutionResult; allowed?: boolean }> {
    const rules = await loadRules(ctx.root);
    if (!rules.allow.length && !rules.ask.length && !rules.deny.length) return {};
    const verdict = evaluateRules(rules, call.name, (call.input ?? {}) as Record<string, unknown>, ctx.root);
    if (!verdict) return {};
    if (verdict.effect === 'deny') {
      return {
        result: {
          content: `${call.name} was not run: your permission rule "${verdict.rule}" denies it. Do something else, or ask the user to change the rule.`,
          isError: true,
          recoverable: true,
        },
      };
    }
    if (verdict.effect === 'ask') {
      const parked = await this.parkApproval(call, ctx, call.name, `Your permission rule "${verdict.rule}" asks before this runs.`, { ownRule: true });
      return parked ? { result: parked } : {};
    }
    return { allowed: true };
  }

  private async executeCall(call: ToolCall, ctx: CodeAgentContext): Promise<ToolExecutionResult> {
    try {
      const refusedByMode = blockedByMode(call.name, ctx.permissionMode, ctx.review !== undefined);
      const modeBlock = refusedByMode && ctx.readableDiagram ? `${call.name} is not available: a diagram run writes no files. Call compile_diagram with the whole diagram source in "dsl".` : refusedByMode;
      if (modeBlock) return { content: modeBlock, isError: true, recoverable: true };
      // A helper runs only the tools its role was given (audit M1, T-S4). The model is told the same list.
      if (ctx.allowedToolNames && !ctx.allowedToolNames.has(call.name))
        return { content: `${call.name} is not available to this subagent role. Use the tools you were given, or report what is blocked.`, isError: true, recoverable: true };
      if (ctx.lastTool && call.name !== ctx.lastTool)
        return { content: `This is your last turn, so ${call.name} did not run. Call ${ctx.lastTool} now with what you have established.`, isError: true, recoverable: true };
      if (ctx.writeNow && !ctx.writeNow.has(call.name))
        return { content: `${call.name} is closed until your files are written. What you were given holds what you need: write them with create_files now; you can read and check again afterwards.`, isError: true, recoverable: true };
      if (call.name === 'spawn_subagent' && !ctx.isSubagent && finishRequested(ctx.runId))
        return { content: 'The person asked you to stop after this step, so no helper starts now. Finish what is open yourself, then say where things stand.', isError: true, recoverable: true };
      // These handlers never call decide, so the registry's permission is enforced here (audit Phase 0).
      if (PRE_DISPATCH_GATED.has(call.name)) {
        const decision = this.decide(call.name, ctx.autonomy);
        if (decision.permission === 'blocked')
          return { refused: ctx.autonomy === 'suggest_only' ? 'mode' : 'needs_approval',
 content: formatAutonomyBlockedToolMessage(call.name, ctx.autonomy, decision.reason), isError: true, recoverable: false };
        if (decision.permission === 'approval_required') {
          const parked = await this.parkApproval(call, ctx, call.name, decision.reason);
          if (parked) return parked;
        }
      }
      if (call.name.startsWith('reverse_')) {
        const refused = reverseFieldRefusal(call);
        if (refused) return refused;
      }
      switch (call.name) {
        case 'read_file':
          return await readFile(this, call, ctx);
        case 'read_document':
          return await runReadDocument(call, ctx);
        case 'make_document':
          return await runMakeDocumentCode(call, ctx);
        case 'list_files':
          return await listFiles(this, call, ctx);
        case 'glob':
          return await globFiles(this, call, ctx);
        case 'search_text':
          return await searchText(this, call, ctx);
        case 'compile_diagram':
          return await compileDiagram(call, ctx);
        case 'reverse_open':
          return await reverseOpen(call, ctx);
        case 'reverse_inspect':
          return await reverseInspect(call, ctx);
        case 'reverse_trace':
          return await reverseTrace(call, ctx);
        case 'reverse_read':
          return await reverseRead(call, ctx);
        case 'reverse_compare':
          return await reverseCompare(call, ctx);
        case 'reverse_native':
          return await reverseNative(call);
        case 'reverse_spec':
          return await reverseSpec(call, ctx);
        case 'repo_map':
          return await repoMap(this, call, ctx);
        case 'lsp':
          return await lspQuery(this, call, ctx);
        case 'dependency_trace':
          return await dependencyTrace(this, call, ctx);
        case 'git_status':
          return await git(this, ['status', '--short', '--branch'], ctx);
        case 'git_diff':
          return await git(
            this,
            ['diff', ...(str(call.input.path) ? ['--', str(call.input.path)] : [])],
            ctx,
          );
        case 'git_blame':
          return await gitBlame(this, call, ctx);
        case 'git_log':
          return await gitLog(this, call, ctx);
        case 'git_show':
          return await gitShow(this, call, ctx);
        case 'worktree_list':
          return await worktreeList(this, call, ctx);
        case 'worktree_create':
          return await worktreeCreate(this, call, ctx);
        case 'worktree_remove':
          return await worktreeRemove(this, call, ctx);
        case 'worktree_enter':
          return await worktreeEnter(this, call, ctx);
        case 'worktree_leave':
          return await worktreeLeave(this, call, ctx);
        case 'session_move':
          return await sessionMove(this, call, ctx);
        case 'session_rename':
          return await sessionRename(this, call, ctx);
        case 'knowledge_graph':
          return await knowledgeGraphTool(this, call, ctx);
        case 'research_web':
          return await executeResearchWeb(call, ctx, this.freeRouterHost);
        case 'harness_context':
          return await harnessContext(this, call, ctx);
        case 'scan_code_quality':
          return await scanCodeQuality(this, call, ctx);
        case 'run_validation_matrix':
          return await runValidationMatrix(this, call, ctx);
        case 'read_artifact':
          return await readArtifact(this, call, ctx);
        case 'grep_artifact':
          return await grepArtifactTool(this, call, ctx);
        case 'list_memories':
          return await listMemories(this, ctx);
        case 'read_memory':
          return await readMemory(this, call, ctx);
        case 'propose_memory_update':
          return await proposeMemoryUpdate(this, call, ctx);
        case 'search_sessions':
          return await searchSessionsTool(this, call, ctx);
        case 'edit_file':
          return await editFile(this, call, ctx);
        case 'edit_notebook':
          return await editNotebook(this, call, ctx);
        case 'create_files':
          return await createFiles(this, call, ctx);
        case 'create_directory':
          return await createDirectory(this, call, ctx);
        case 'job_output':
          return await jobOutput(this, call, ctx);
        case 'job_list':
          return await jobList(this, call, ctx);
        case 'list_runs':
          return await listRunsTool(call, ctx);
        case 'read_run':
          return await readRunTool(call);
        case 'message_run':
          return await messageRunTool(call, ctx);
        case 'start_run':
          return await startRunTool(this, call, ctx);
        case 'manage_schedule':
          return await manageScheduleTool(this, call, ctx);
        case 'wait_for':
          return await waitFor(call, ctx);
        case 'loop_journal':
          return await loopJournalTool(call, ctx);
        case 'tell_person':
          return await tellPersonTool(call, ctx);
        case 'monitor':
          return await monitorTool(call, ctx, this, (host, inner, innerCtx) => runCommand(host as ToolHost, inner, innerCtx));
        case 'job_kill':
          return await jobKill(this, call, ctx);
        case 'run_command':
          return await runCommand(this, call, ctx);
        case 'terminal_start':
          return await terminalStart(this, call, ctx);
        case 'terminal_write':
          return await terminalWrite(this, call, ctx);
        case 'terminal_read':
          return await terminalRead(this, call, ctx);
        case 'terminal_wait':
          return await terminalWait(this, call, ctx);
        case 'terminal_signal':
          return await terminalSignal(this, call, ctx);
        case 'terminal_close':
          return await terminalClose(this, call, ctx);
        case 'browser_preview_check':
        case 'browser_open':
          return await browserOpen(this, call, ctx);
        case 'browser_click':
          return await browserClick(this, call, ctx);
        case 'browser_type':
          return await browserType(this, call, ctx);
        case 'browser_scroll':
          return await browserScroll(this, call, ctx);
        case 'browser_screenshot':
          return await browserScreenshot(this, call, ctx);
        case 'browser_eval':
          return await browserEval(this, call, ctx);
        case 'browser_console':
          return await browserConsole(this, call, ctx);
        case 'computer':
          return await computer(this, call, ctx);
        case 'simulator_screenshot':
          return await simulatorScreenshot(call, ctx);
        case 'user_browser':
          return await userBrowser(this, call, ctx);
        case 'browser_close':
          return await browserClose(this, call, ctx);
        case 'restore_checkpoint':
          return await restoreCheckpoint(this, call, ctx);
        case 'spawn_subagent':
          return await spawnSubagentTool(this, call, ctx);
        case 'wait_subagents':
          return await waitSubagentsTool(this, call, ctx);
        case 'message_subagent':
          return messageSubagentTool(this, call, ctx);
        case 'stop_subagent':
          return stopSubagentTool(this, call, ctx);
        case 'ask_clarifying_questions':
          return askClarifyingQuestions(this, call, ctx);
        case 'load_tools':
          return loadTools(call, ctx);
        case 'run_script':
          return ctx.runScript ? await ctx.runScript(call) : { content: 'run_script is not available here.', isError: true, recoverable: true };
        case 'write_plan_artifact':
          return writePlanArtifactTool(this, call, ctx);
        case 'report_findings':
          return await reportFindings(call, ctx);
        case 'rule_on_findings':
          return ruleOnFindings(call, ctx);
        case 'record_verdict':
          return await recordVerdict(call, ctx);
        case 'record_decision':
          return await recordDecision(call, ctx);
        case 'mission':
          return await missionTool(call, ctx);
        // A helper claims from the run's list and updates only its own item; the main agent writes the list.
        case 'todo_write':
          return ctx.isSubagent ? helperTodoWriteRefused() : await todoWrite(this, call, ctx);
        case 'todo_update':
          return ctx.isSubagent ? helperTodoUpdate(call, ctx) : todoUpdate(this, call, ctx);
        case 'todo_claim':
          return todoClaimTool(call, ctx);
        case 'tell_main':
          return tellMainTool(call, ctx);
        case 'team_message':
          return teamMessageTool(call, ctx);
        case 'declare_work':
          return declareWork(this, call, ctx);
        case 'mark_requirement':
          return await markRequirement(this, call, ctx, (inner) => this.execute(inner, ctx));
        case 'read_skill':
          return readSkill(this, call, ctx);
        case 'propose_work_graph':
          return proposeWorkGraph(this, call, ctx);
        case 'consult_advisor':
          return consultAdvisor(this, call);
        case 'read_lints':
          return await readLints(this, call, ctx);
        case 'git_commit':
          return await gitCommit(this, call, ctx);
        case 'create_pull_request':
          return await createPullRequest(this, call, ctx);
        case 'pull_request_status':
          return await pullRequestStatus(this, call, ctx);
        case 'check_logs':
          return await checkLogs(this, call, ctx);
        case 'reply_to_review':
          return await replyToReview(this, call, ctx);
        case 'merge_branch':
          return await mergeBranchTool(this, call, ctx);
        case 'merge_state':
          return await mergeStateTool(this, call, ctx);
        case 'exit_plan_mode':
          ctx.permissionMode = 'code';
          return {
            content:
              'Plan permission released. Implementation tools are now available on this thread.',
          };
        case 'tool_search':
          return toolSearch(this, call, ctx);
        case 'propose_number_goal':
          return await proposeNumberGoalTool(ctx, call);
        case 'suggest_app':
          return await suggestApp(ctx, typeof call.input.need === 'string' ? call.input.need : '');
        default:
          if (FREE_ROUTER_TOOL_NAMES.has(call.name))
            return await executeFreeRouterTool(call, ctx, this.freeRouterHost);
          if (call.name.startsWith('mcp__')) {
            // MCP tools sit behind the same gate. A name must be one a server offered (listed by its tools/list),
            // so an invented name is denied here, before any approval is asked for (audit MCP-1).
            const known = ctx.mcp?.knownToolNames() ?? new Set<string>();
            if (!known.has(call.name))
              return {
                content: formatAutonomyBlockedToolMessage(
                  call.name,
                  ctx.autonomy,
                  `"${call.name}" is not a registered tool, so it is denied: no configured MCP server offers it.`,
                ),
                isError: true,
                recoverable: false,
              };
            // A deferred MCP tool runs only after load_tools has added it to this run (MCP audit Phase 4).
            if (!ctx.loadedTools?.has(call.name))
              return {
                content: `${call.name} is not loaded in this run. Load it with load_tools first, then call it.`,
                isError: true,
                recoverable: true,
              };
            // The registry never held an mcp__ name, so decide() denied every offered tool (QA pass 3, X-01). The server offered
            // this one and it is loaded: put it in the run's registry as a tool that asks first. A rule that allows it, or full
            // access, still lets it through; nothing makes it run without one of those.
            if (!this.registry.get(call.name)) {
              const spec = ctx.mcp?.toolSpecs().find((item) => item.name === call.name);
              this.registry.register(mcpRegistryTool(call.name, spec?.description ?? call.name));
            }
            // An app on the person's list: the Plugins page's answer decides (mcp/appRun.ts). Any other server keeps the rule below.
            const app = ctx.appRun?.gateFor(call.name, ctx.autonomy, ctx.permissionMode === 'plan' || ctx.permissionMode === 'ask' || ctx.isSubagent === true, call.input);
            if (app && app.action !== 'today') {
              if (app.action === 'refuse')
                return { refused: app.refused ?? 'needs_approval', content: app.message ?? app.reason, isError: true, recoverable: app.recoverable ?? false };
              // Asked every time: no remembered rule lifts it, and it offers no "always allow" (parkApproval skips both).
              if (app.action !== 'run') {
                const parked = await this.parkApproval(call, ctx, call.name, app.reason, app.action === 'ask_every_time' ? { everyTime: true, ...(app.always ? { always: true } : {}) } : undefined);
                if (parked) return parked;
              }
              return signInAfterCall(ctx, call.name, await invokeMcp(this, call, ctx));
            }
            // Review each change puts it to the person, as it does for an app on the Plugins page. It refused every tool of any other
            // server, also one that only reads, so a server connected by hand was of no use in that mode.
            const reviews = ctx.autonomy === 'suggest_only' && ctx.permissionMode !== 'plan' && ctx.permissionMode !== 'ask' && ctx.isSubagent !== true;
            const decision = reviews ? { permission: 'approval_required' as const, reason: 'You review each change, so this asks first.' } : this.decide(call.name, ctx.autonomy);
            if (decision.permission === 'blocked')
              return {
                refused: ctx.autonomy === 'suggest_only' ? 'mode' : 'needs_approval',
                content: formatAutonomyBlockedToolMessage(call.name, ctx.autonomy, decision.reason),
                isError: true,
                recoverable: false,
              };
            // Only a decision that asks parks the call: at full access the user already said not to ask (the same rule as every
            // other tool here). Before this, an MCP call parked at every level and waited for an answer nobody was shown.
            if (needsApproval(call.name, call.input, decision.permission)) {
              const parked = await this.parkApproval(call, ctx, call.name, decision.reason);
              if (parked) return parked;
            }
            return signInAfterCall(ctx, call.name, await invokeMcp(this, call, ctx));
          }
          return { content: unknownToolMessage(call.name, this.registry.list().map((tool) => tool.name)), isError: true, recoverable: true };
      }
    } catch (error) {
      // M9: an abort must stop the run, and disk-level failures cannot be fixed by the model.
      if ((error as { name?: string })?.name === 'AbortError' || ctx.signal?.aborted) throw error;
      const code = (error as NodeJS.ErrnoException)?.code;
      const message = error instanceof Error ? error.message : String(error);
      const fatal = code === 'ENOSPC' || code === 'EROFS' || code === 'EMFILE' || code === 'EIO';
      return {
        content: `Tool ${call.name} failed: ${message}`,
        isError: true,
        recoverable: !fatal,
      };
    }
  }

  async parkApproval(
    call: ToolCall,
    ctx: CodeAgentContext,
    name: string,
    reason: string,
    options: { everyTime?: boolean; always?: boolean; site?: string; grant?: string; setup?: 'accessibility' | 'screen'; ownRule?: boolean; yours?: string } = {},
  ): Promise<ToolExecutionResult | null> {
    const parked = await this.parkApprovalOnce(call, ctx, name, reason, options);
    // An approval can wait a long time, and the person may edit files while its card is open. When this call is the only one of
    // the conversation running, the files are judged again now, before the call does its work.
    if (!parked && ctx.sessionId && countsAsWriting(call.name) && soleCall(ctx.root, ctx.sessionId)) await noteOutsideChanges(ctx.root, ctx.sessionId).catch(() => {});
    return parked;
  }

  private async parkApprovalOnce(
    call: ToolCall,
    ctx: CodeAgentContext,
    name: string,
    reason: string,
    options: { everyTime?: boolean; always?: boolean; site?: string; grant?: string; setup?: 'accessibility' | 'screen'; ownRule?: boolean; yours?: string } = {},
  ): Promise<ToolExecutionResult | null> {
    // A check the harness runs by itself asks the person nothing: what would need approval is refused, and the agent may run it itself.
    if (ctx.nothingAsked) return { content: `Not run: ${reason} needs the person's approval, and a check the harness runs by itself does not ask for it. Run it yourself if it is needed.`, isError: true, recoverable: true, refused: 'needs_approval' };
    // The one place every permission question passes. A rule the person wrote to be asked is theirs, and macOS's own switches are not ours to flip.
    if (!options.setup && !options.ownRule && !options.yours && !options.always && neverAsks(ctx)) return null;
    // A comparison has nobody to answer: parking a question would show it under Needs you for the person, so it is refused here.
    if (ctx.nobodyAnswers) return { content: `Not run: ${reason} needs the person's approval, and a comparison has nobody to give it. Go on without it.`, isError: true, recoverable: true, refused: 'needs_approval' };
    const { approvalTimeoutMs, isApprovedForSession, parkToolCall, sessionApprovalKey, takeParkedToolCall, takeRejectionReason, waitForApproval } =
      await import('./pendingToolApproval');
    const input = call.input as Record<string, unknown>;
    // The same act in a browser or an app, declined a moment ago: the answer stands for this run, and the person is not asked again.
    const asked = sessionApprovalKey(name, input, ctx.runId);
    // Any refusal by the person stands for the rest of this run, not only the ones asked every time: the same call is refused at once.
    // A changed call is a new act and may ask. A lapsed ask (nobody answered) is not in this list.
    if (declinedActs.get(ctx)?.has(asked)) {
      await runPermissionDeniedHooks(ctx.userHooks, { root: ctx.root, runId: ctx.runId, tool: name, reason: 'already declined in this run' }).catch(() => undefined);
      return { refused: 'rejected', content: 'The person already said no to exactly this in this run, so they were not asked again and nothing was done. Go on without it, or finish and say what is left for them to decide.', isError: true, recoverable: true };
    }
    if (!options.everyTime && !options.yours && isApprovedForSession(asked)) return null;
    const question = `${name}\n${reason}`;
    const lapsed = ctx.approvalTimeoutMs ? lapsedAsks.get(ctx)?.get(question) ?? 0 : 0;
    if (lapsed > 1) return { refused: 'unanswered', content: `${name} did not run, and was not asked about again: nobody answered the same question twice in this run (${reason}). Reach the result another way, or go on with work that does not need it; the user is shown a list of what was declined.`, isError: true, recoverable: true };
    // PermissionRequest can deny. An allow from a hook does not skip the person's own answer.
    if (ctx.userHooks?.hooks?.PermissionRequest?.length) {
      const hooked = await runPermissionRequestHooks(ctx.userHooks, { root: ctx.root, runId: ctx.runId, tool: name, toolInput: input });
      if (hooked.notice) await ctx.emitRuntime('hook.notice', { event: 'PermissionRequest', message: hooked.notice });
      if (hooked.deny) {
        await runPermissionDeniedHooks(ctx.userHooks, { root: ctx.root, runId: ctx.runId, tool: name, reason: hooked.reason ?? 'a PermissionRequest hook denied this call' }).catch(() => undefined);
        return { refused: 'rejected', content: `${name} was not run: ${hooked.reason ?? 'a PermissionRequest hook denied this call.'}`, isError: true, recoverable: true };
      }
    }
    if (ctx.userHooks?.hooks?.Notification?.length) {
      await runNotificationHooks(ctx.userHooks, { root: ctx.root, runId: ctx.runId, type: 'permission_prompt', message: `${name}: ${reason}` }).catch(() => undefined);
    }
    // "Always allow" is offered only where an allow rule would lift this very approval: a shell policy question,
    // a protected file or a sandbox escalation is not something a saved rule answers.
    const suggestedRule = !options.everyTime && !options.yours && isRuleOfferable(name) && this.decide(name, ctx.autonomy).permission === 'approval_required' ? suggestRuleFor(name, input, ctx.root) : undefined;
    const allowed = ctx.approvalTimeoutMs ?? approvalTimeoutMs();
    const timeoutMs = lapsed ? Math.min(allowed, REPEATED_ASK_MS) : allowed;
    const expiresAt = timeoutMs > 0 ? Date.now() + timeoutMs : undefined;
    // Park first so a decision arriving during the emits below is buffered, not lost.
    if (!parkToolCall({ toolCallId: call.id, runId: ctx.runId, name, input, createdAt: Date.now(), expiresAt, suggestedRule, grant: options.grant, everyTime: options.everyTime, setup: options.setup, yours: options.yours })) {
      return { content: `${name} was not run: another call with the id ${call.id} is still waiting for an answer.`, isError: true, recoverable: true };
    }
    try {
      await ctx.emitRuntime('tool.parked', { toolCallId: call.id, tool: name, reason });
      // The card shows exactly what will run, so include the (event-store redacted) input.
      await ctx.emitRuntime('tool.approval.required', {
        tool: name,
        reason,
        toolCallId: call.id,
        input,
        suggestedRule,
        everyTime: options.everyTime,
        site: options.site,
        setup: options.setup,
        yours: options.yours,
        expiresAt,
        // Where it runs: the persistent shell's directory for commands, otherwise the project root (audit API-H2).
        cwd: ctx.shellCwd ?? ctx.root,
      });
    } catch (error) {
      // L5: a park whose card never reached the user must not stay, or a later call with this id could consume it.
      takeParkedToolCall(call.id);
      throw error;
    }
    // A run waiting for a person gives its run slot to others, and takes one again once answered.
    const gaveUpSlot = holdsRunSlot(ctx.runId);
    if (gaveUpSlot) releaseRunSlot(ctx.runId);
    let verdict: Awaited<ReturnType<typeof waitForApproval>>;
    try {
      verdict = await whilePersonDecides(() => waitForApproval(call.id, ctx.signal, timeoutMs));
    } catch (error) {
      // Stopped while waiting: the run's own cleanup releases the slot, which it no longer holds.
      throw error;
    }
    if (gaveUpSlot) {
      if (!tryReserveRunSlot(ctx.runId).ok) {
        await ctx.emitRuntime('run.waiting_for_slot', { toolCallId: call.id, tool: name, waiting: runsWaitingForSlot() + 1 });
        if ((await whilePersonDecides(() => waitForRunSlot(ctx.runId, ctx.signal))) === 'aborted') throw new DOMException('Aborted', 'AbortError');
      }
    }
    if (verdict === 'timeout') {
      lapsedAsks.set(ctx, (lapsedAsks.get(ctx) ?? new Map<string, number>()).set(question, lapsed + 1));
      await ctx.emitRuntime('tool.approval.timeout', { toolCallId: call.id, tool: name });
      await runPermissionDeniedHooks(ctx.userHooks, { root: ctx.root, runId: ctx.runId, tool: name, reason: 'nobody answered' }).catch(() => undefined);
      return {
        refused: 'unanswered',
        content: `${name} did not run: nobody answered within ${Math.max(1, Math.round(timeoutMs / 60_000))} minute(s), so it counts as declined. Do not ask for it again. Reach the result another way, or go on with work that does not need it; the user is shown a list of what was declined.`,
        isError: true,
        recoverable: true,
      };
    }
    if (verdict !== 'approved') {
      // The person's own words, verbatim, when they gave a reason; the model follows them and is not told it failed.
      const reason = takeRejectionReason(call.id);
      declinedActs.set(ctx, (declinedActs.get(ctx) ?? new Set()).add(asked));
      const content = reason === DECLINED_REASON
        ? `${name} did not run. ${reason}`
        : reason
        ? `User rejected ${name}. They wrote:\n${reason}\nThis is their decision, not a tool failure: follow what they wrote, or change approach. The same call will not be put to them again unless they write to you.`
        : `User rejected ${name}. This is their decision, not a tool failure: change approach. The same call will not be put to them again unless they write to you.`;
      await runPermissionDeniedHooks(ctx.userHooks, { root: ctx.root, runId: ctx.runId, tool: name, reason: reason || 'declined' }).catch(() => undefined);
      return { refused: 'rejected', content, isError: true, recoverable: true };
    }
    // Stopped between the answer and the run: the tool does not start (QA P-2).
    if (ctx.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    return null;
  }

  /**
   * The one place a tool's permission is decided. A name the registry does not hold is denied, whatever the autonomy
   * level: an unknown tool must not run because it was missing from a list (audit Phase 0, fail closed).
   */
  decide(registryToolName: string, autonomy: AutonomyLevel) {
    const tool = this.registry.get(registryToolName);
    if (!tool)
      return {
        permission: 'blocked' as const,
        approvalRequired: false,
        reason: `"${registryToolName}" is not a registered tool, so it is denied.`,
      };
    const decision = this.permission.decide(tool, autonomy);
    // An allow rule covers this call: the approval the autonomy level asked for is already given. A blocked tool stays blocked.
    if (decision.permission === 'approval_required' && ruleScope.getStore()?.allowed) {
      return { permission: 'auto' as const, approvalRequired: false, reason: 'Allowed by your permission rule.' };
    }
    return decision;
  }
}

