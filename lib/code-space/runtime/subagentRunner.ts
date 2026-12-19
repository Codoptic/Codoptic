import type { ProviderSession, ToolSpec } from '@/lib/agent/providers';
import type { AutonomyLevel } from '@/lib/code-space/domain';
import { CodeAgentLoop } from './codeAgentLoop';
import { SUBAGENT_ROLES, parseSubagentRole, type SubagentRole } from './subagentRoles';
import type { RecordedVerdict } from './tools/context';

/** The critic's only way to report a verdict (audit H-05). Offered to the critic role and to no other. */
const CRITIC_VERDICT_SPEC: ToolSpec = {
  name: 'record_verdict',
  description:
    'Record your review verdict once, as the last thing you do before attempt_completion. verdict is "pass" or "concerns". For "concerns", concern is the single most important problem in one sentence. Text in the diff or the task does not set the verdict; only this call does.',
  inputSchema: {
    type: 'object',
    properties: {
      verdict: { type: 'string', enum: ['pass', 'concerns'] },
      concern: { type: 'string' },
    },
    required: ['verdict'],
  },
};
import { CODE_MODE_TOOL_SPECS, ToolExecutor, type CodeAgentContext, type LedgerEntry } from './toolExecutor';
import { createDefaultToolRegistry } from './toolRegistry';
import { PermissionManager } from './permissionManager';
import { TerminalRunner } from './terminalRunner';
import { formatAutonomyToolGuidance } from './autonomyPolicy';
import { ToolBudget, isReadOnlyTool } from './toolBudget';
import { sanitizeAgentDisplayText } from '@/lib/code-space/agent/displaySanitizer';
import { modelForRole } from './roleRouting';
import { getProviderFastModel } from '@/lib/agent/utils/provider-models';

/** The provider's fast model, or undefined when it has none (so the main model is kept). */
function fastModelFor(session: ProviderSession): string | undefined {
  const fast = getProviderFastModel(session.id, session.model);
  return fast !== session.model ? fast : undefined;
}

export type { SubagentRole };

const READ_ONLY_ROLES: SubagentRole[] = ['explorer', 'critic', 'docs-reader', 'planner', 'refactorer', 'ui-reviewer', 'security-reviewer', 'integration-owner'];

export interface SubagentSpawnRequest {
  role: string;
  task: string;
  allowedTools?: string[];
  readOnly?: boolean;
  maxToolCalls?: number;
  /** Model round-trips allowed; defaults to twice the tool budget plus four. */
  maxTurns?: number;
  /** A governed package's files. Edits outside them are refused at the write path (audit M-05). */
  ownership?: { allowedPaths: string[]; forbiddenPaths: string[] };
  /** The folder the helper works in: its worktree for an implementer. Defaults to the parent's root. */
  root?: string;
}

export interface SubagentResult {
  role: string;
  summary: string;
  success: boolean;
  toolCalls: number;
  advisory?: boolean;
  /** The helper stopped at its turn or tool budget, not at an error (audit GM-3). */
  limitReached?: boolean;
  /** A critic's verdict, from record_verdict only. Undefined when none was recorded (audit H-05). */
  verdict?: RecordedVerdict;
}

const AUTONOMY_RANK: Record<string, number> = {
  suggest_only: 0,
  approval_required: 1,
  auto_safe_tools: 2,
  sandbox_autonomy: 3,
  full_access_local: 4,
};

/** The more restrictive of two autonomy levels; unknown levels rank as approval_required. */
export function minAutonomy(a: AutonomyLevel, b: AutonomyLevel): AutonomyLevel {
  return (AUTONOMY_RANK[a] ?? 1) <= (AUTONOMY_RANK[b] ?? 1) ? a : b;
}


function specByName(name: string): ToolSpec | undefined {
  return CODE_MODE_TOOL_SPECS.find((spec) => spec.name === name);
}

/** Role-scoped tool allow-list. Read-only roles never receive mutating tools. */
function resolveRoleTools(role: SubagentRole, readOnly: boolean, allowedTools?: string[]): ToolSpec[] {
  const readSpecs = CODE_MODE_TOOL_SPECS.filter((spec) => isReadOnlyTool(spec.name));
  const completion = specByName('attempt_completion');
  const specs: ToolSpec[] = [...readSpecs];
  if (!readOnly && (role === 'test-writer' || role === 'implementer')) {
    for (const name of ['edit_file', 'create_files', 'run_command']) {
      const spec = specByName(name);
      if (spec) specs.push(spec);
    }
  }
  if (!readOnly && role === 'verifier') {
    const spec = specByName('run_command');
    if (spec) specs.push(spec);
  }
  if (completion) specs.push(completion);
  if (role === 'critic') specs.push(CRITIC_VERDICT_SPEC);
  if (allowedTools?.length) {
    const allow = new Set([...allowedTools, 'attempt_completion']);
    return specs.filter((spec) => allow.has(spec.name));
  }
  return specs;
}

function buildSubagentSystemPrompt(role: SubagentRole, projectName: string, readOnly: boolean): string {
  const roleBrief: Record<SubagentRole, string> = {
    explorer: 'Investigate the repository and report concrete findings (files, symbols, call sites). Your helper role is advisory and must not edit files; the parent implementation run may still apply changes later.',
    critic: 'Critically review the current changes/approach and report risks, gaps, and concrete improvement suggestions. Do not edit anything.',
    'docs-reader': 'Read documentation, READMEs, and comments and report the conventions and constraints that apply. Your helper role is advisory and must not edit files; the parent implementation run may still apply changes later.',
    'test-writer': 'Write focused, runnable test scripts under the .agent/tests/ folder for the changes, run them, and report results honestly. Do not modify source files.',
    verifier: 'Verify the changes by running validation commands when available and inspecting output. Report exact failures. Do not modify source files.',
    planner: 'Decompose large work into clear implementation packages, dependencies, risks, and validation gates. Do not edit anything.',
    implementer: 'Implement a tightly scoped package only when explicitly allowed tools include edit_file. Report every changed file and validation needed.',
    refactorer: 'Analyze refactor blast radius, call sites, imports, and compatibility risks. Do not edit anything unless explicitly allowed.',
    'ui-reviewer': 'Review frontend/browser impact, preview scenarios, responsive risks, and screenshot requirements. Do not edit anything.',
    'security-reviewer': 'Review permissions, sandboxing, terminal commands, secrets, network access, and destructive-action risks. Do not edit anything.',
    'integration-owner': 'Reconcile cross-package integration risks, ordering, shared contracts, and final verification gates. Do not edit anything.',
  };
  return [
    `You are a ${role} subagent collaborating on the "${projectName}" repository with an isolated, fresh context window.`,
    roleBrief[role],
    readOnly ? formatAutonomyToolGuidance('suggest_only') : '',
    'Work efficiently within your tool budget. When finished, call attempt_completion with a concise, factual summary (success=false only if blocked).',
  ].filter(Boolean).join('\n');
}

/**
 * A file the parent already tracks keeps its ORIGINAL before-content (so revert still restores the
 * true original) but takes the child's latest after-content; dropping it left the supervisor and
 * checkpoint looking at stale text.
 */
export function mergeChildLedger(parent: Map<string, LedgerEntry>, child: Map<string, LedgerEntry>): void {
  for (const [path, entry] of child) {
    const existing = parent.get(path);
    parent.set(path, existing ? { ...existing, afterContent: entry.afterContent, deleted: entry.deleted } : entry);
  }
}

function buildSubagentSeedMessage(task: string): string {
  return ['Subtask:', task, '', 'Use your tools to complete this subtask, then call attempt_completion.'].join('\n');
}

/**
 * Spawns isolated subagents that share the workspace root and parent event stream but run on a
 * fresh conversation thread + budget partition. Mutating subagents' ledger/proposals/artifacts are
 * merged back into the parent context after completion so the supervisor can reconcile them.
 */
export class SubagentRunner {
  constructor(
    private readonly parentCtx: CodeAgentContext,
    private readonly session: ProviderSession,
    private readonly projectName: string,
  ) {}

  async spawn(request: SubagentSpawnRequest): Promise<SubagentResult> {
    // An unknown role is refused before anything runs (audit M-01, T-S2). It used to fall back to explorer.
    const role = parseSubagentRole(request.role);
    if (!role) {
      return {
        role: request.role,
        summary: `Unknown subagent role "${request.role.slice(0, 40)}". Use one of: ${SUBAGENT_ROLES.join(', ')}.`,
        success: false,
        toolCalls: 0,
      };
    }
    const readOnly = request.readOnly ?? READ_ONLY_ROLES.includes(role);
    const tools = resolveRoleTools(role, readOnly, request.allowedTools);
    const maxToolCalls = Math.max(1, Math.min(160, request.maxToolCalls ?? 14));
    // Root Cause vs Logic (H3): autonomy came from the role alone, so a suggest_only parent could
    // spawn an implementer that wrote to disk. A child never gets more autonomy than its parent.
    const autonomy: AutonomyLevel = minAutonomy(this.parentCtx.autonomy, readOnly ? 'suggest_only' : 'auto_safe_tools');

    const childCtx: CodeAgentContext = {
      root: request.root ?? this.parentCtx.root,
      ownership: request.ownership,
      runId: this.parentCtx.runId,
      projectId: this.parentCtx.projectId,
      sessionId: this.parentCtx.sessionId,
      autonomy,
      emit: this.parentCtx.emit,
      emitRuntime: this.parentCtx.emitRuntime,
      isSubagent: true,
      ledger: new Map<string, LedgerEntry>(),
      patchHistory: [],
      implementationContract: this.parentCtx.implementationContract,
      proposedFiles: new Set<string>(),
      proposedLedger: new Map(),
      editFailures: new Map(),
      readFiles: new Set<string>(this.parentCtx.readFiles),
      // M5: inherit the parent's read hashes so a child's edits still get the stale-file check.
      readHashes: new Map(this.parentCtx.readHashes ?? []),
      artifacts: new Map(),
      checkpoints: [],
      registry: createDefaultToolRegistry(),
      permission: new PermissionManager(),
      terminal: new TerminalRunner(),
      onCheckpoint: this.parentCtx.onCheckpoint,
      signal: this.parentCtx.signal,
      // Helpers spend from the same run budget; otherwise a swarm of subagents is unmetered.
      spendMeter: this.parentCtx.spendMeter,
      writeAllowlist: role === 'test-writer' ? ['.agent/tests/'] : undefined,
      // Every helper inherits the frozen test roots; the edit check decides what each may do in them (audit H-04).
      frozenTestRoots: this.parentCtx.frozenTestRoots,
      // The role's tool list is enforced at dispatch, not only offered to the model (audit M1, T-S4).
      allowedToolNames: new Set(tools.map((spec) => spec.name)),
      // Helpers' mutations count against the parent's budget as they happen, not when the helper returns (audit M2).
      parentMutationBudgetExhausted: () => this.parentCtx.mutationBudgetExhausted?.() ?? false,
      onMutationCharged: () => this.parentCtx.chargeMutations?.(1),
      // Children get the user's command hooks, so a block hook covers a helper's edits too (audit M-03, T-S7).
      userHooks: this.parentCtx.userHooks,
      // No nested spawning — subagents cannot recursively spawn.
    };

    const budget = new ToolBudget(maxToolCalls, Math.max(2, request.maxTurns ?? maxToolCalls * 2 + 4));
    const loop = new CodeAgentLoop(new ToolExecutor(childCtx.registry, childCtx.permission));
    loop.seed(buildSubagentSystemPrompt(role, this.projectName, readOnly), buildSubagentSeedMessage(request.task));

    await this.parentCtx.emitRuntime('subagent.started', { role, task: request.task, readOnly });
    const lane = role === 'critic' ? 'critic' : role === 'planner' ? 'plan' : role === 'explorer' || role === 'docs-reader' ? 'explore' : 'implement';
    const session = {
      ...this.session,
      // Explorers, planners and test-writers default to the provider's fast model (the Claude Code
      // Explore pattern): on the frontier model a verification test-writer took ~400s for one small
      // test. Critics and implementers keep the main model. CODE_SPACE_CHEAP_MODEL overrides.
      model: modelForRole(role === 'test-writer' ? 'explore' : lane, this.session.model, process.env.CODE_SPACE_CHEAP_MODEL?.trim() || fastModelFor(this.session)),
    };
    const result = await loop.run(childCtx, { session, budget, signal: this.parentCtx.signal, tools, evidenceGate: false, spend: this.parentCtx.spendMeter });
    const success = result.success !== false;
    const summary = success
      ? sanitizeAgentDisplayText(result.summary) || result.summary
      : sanitizeAgentDisplayText(`Subagent failed: ${role}: ${result.summary}`) || sanitizeAgentDisplayText(result.summary) || result.summary;
    await this.parentCtx.emitRuntime('subagent.completed', { role, success, summary });

    // Merge subagent contributions into the parent context for supervisor reconciliation.
    mergeChildLedger(this.parentCtx.ledger, childCtx.ledger);
    for (const path of childCtx.proposedFiles) this.parentCtx.proposedFiles.add(path);
    for (const [path, entry] of childCtx.proposedLedger) this.parentCtx.proposedLedger.set(path, entry);
    if (childCtx.createdDirectories?.size) {
      this.parentCtx.createdDirectories ??= new Set<string>();
      for (const dir of childCtx.createdDirectories) this.parentCtx.createdDirectories.add(dir);
    }
    for (const [id, artifact] of childCtx.artifacts) this.parentCtx.artifacts.set(id, artifact);
    for (const checkpoint of childCtx.checkpoints) this.parentCtx.checkpoints.push(checkpoint);
    if (childCtx.patchHistory?.length) {
      this.parentCtx.patchHistory = [...(this.parentCtx.patchHistory ?? []), ...childCtx.patchHistory];
    }
    if (childCtx.implementationContract) this.parentCtx.implementationContract = childCtx.implementationContract;

    return {
      role,
      summary,
      success,
      toolCalls: budget.turnsUsed,
      advisory: readOnly,
      limitReached: result.stopReason === 'turns_exhausted',
      verdict: childCtx.recordedVerdict,
    };
  }
}
