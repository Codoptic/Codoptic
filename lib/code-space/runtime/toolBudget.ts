/**
 * Tool budgeting for the agentic Code loop.
 *
 * Read-only tools are free: the agent should "keep reading, exploring, never
 * exhaust." Only mutating/command tools spend the request's tool budget. A
 * separate hard turn cap stops runaway read-only loops from spinning forever.
 */
const READ_ONLY_TOOLS = new Set([
  'wait_subagents',
  'compile_diagram',
  'record_verdict',
  'report_findings',
  'rule_on_findings',
  'read_file',
  'job_output',
  'job_list',
  'load_tools',
  // The script itself changes nothing; each call it makes is counted on its own.
  'run_script',
  'list_files',
  'search_text',
  'repo_map',
  'dependency_trace',
  'lsp',
  'git_status',
  'git_diff',
  'research_web',
  'web_search',
  'fetch_url',
  'deep_research',
  'semantic_search',
  'analyze_image',
  'ocr_document',
  'decide',
  'harness_context',
  'glob',
  'scan_code_quality',
  'read_artifact',
  'grep_artifact',
  'list_memories',
  'read_memory',
  'propose_memory_update',
  'search_sessions',
  'list_runs',
  'read_run',
  // Plan-mode terminal tools: they never mutate source files (the artifact is written by the runtime).
  'ask_clarifying_questions',
  'write_plan_artifact',
  'read_skill',
  'todo_write',
  'todo_update',
  'consult_advisor',
  'read_lints',
  'propose_work_graph',
]);

/** They change other conversations or this one's timing, never a file of the project, so a check made before them still holds. */
const OUTSIDE_THE_FILES = new Set(['message_run', 'start_run', 'manage_schedule', 'wait_for']);

export function isReadOnlyTool(name: string): boolean {
  return READ_ONLY_TOOLS.has(name);
}

/**
 * Tools that count against the mutation budget. propose_memory_update stays read-only for the plan and
 * ask allowances, but a successful call writes /memories, so it must be charged (audit TL-6).
 */
export function isMutatingTool(name: string): boolean {
  return (!isReadOnlyTool(name) && !OUTSIDE_THE_FILES.has(name)) || name === 'propose_memory_update';
}

/**
 * A command is how work gets checked, not a change to it, so it has an allowance of its own. Counted with the edits, a
 * helper's test runs used up its 60 and its next fix was refused (re-bench cmp6-end: 113 commands against 39 edits).
 */
export function isCommandTool(name: string): boolean {
  return name === 'run_command';
}

/** Commands allowed for each change allowed: a fix is usually run more than once. */
const COMMANDS_PER_CHANGE = 2;

export class ToolBudget {
  private mutations = 0;
  private commands = 0;
  private turns = 0;

  constructor(
    private readonly maxMutations: number,
    private readonly maxTurns: number,
  ) {}

  /** Count one model round-trip. */
  recordTurn(): void {
    this.turns += 1;
  }

  /** Charge a tool call. Read-only tools cost nothing. */
  charge(toolName: string): void {
    if (isCommandTool(toolName)) this.commands += 1;
    else if (isMutatingTool(toolName)) this.mutations += 1;
  }

  /** Why this call may not run, or nothing. Changes and commands are counted apart. */
  refusal(toolName: string): string | undefined {
    if (isCommandTool(toolName)) {
      const max = this.maxMutations * COMMANDS_PER_CHANGE;
      return this.commands >= max ? `Command budget exhausted (${this.commands}/${max}). Finish with the current state and say what is unchecked.` : undefined;
    }
    return isMutatingTool(toolName) && this.mutationBudgetExhausted()
      ? `Mutation budget exhausted (${this.mutations}/${this.maxMutations}). Finish with the current state and exact blockers.`
      : undefined;
  }

  get mutationsUsed(): number {
    return this.mutations;
  }

  get turnsUsed(): number {
    return this.turns;
  }

  get max(): number {
    return this.maxMutations;
  }

  /** Whether the next mutating tool call would exceed the mutation budget. */
  mutationBudgetExhausted(): boolean {
    return this.mutations >= this.maxMutations;
  }

  /** Model round-trips left before the hard cap. */
  turnsRemaining(): number {
    return Math.max(0, this.maxTurns - this.turns);
  }

  /** Whether the hard turn cap has been reached. */
  turnsExhausted(): boolean {
    return this.turns >= this.maxTurns;
  }

  /** The loop must stop entirely. */
  exhausted(): boolean {
    return this.turnsExhausted();
  }

  /** Close to a limit — the loop should nudge the model to converge. */
  nearExhaustion(): boolean {
    return this.turns >= this.maxTurns - 2 || this.mutations >= this.maxMutations - 1;
  }
}
