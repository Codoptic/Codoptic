/**
 * Tool budgeting for the agentic Code loop.
 *
 * Read-only tools are free: the agent should "keep reading, exploring, never
 * exhaust." Only mutating/command tools spend the request's tool budget. A
 * separate hard turn cap stops runaway read-only loops from spinning forever.
 */
const READ_ONLY_TOOLS = new Set([
  'compile_diagram',
  'record_verdict',
  'report_findings',
  'rule_on_findings',
  'read_file',
  'job_output',
  'load_tools',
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

export function isReadOnlyTool(name: string): boolean {
  return READ_ONLY_TOOLS.has(name);
}

/**
 * Tools that count against the mutation budget. propose_memory_update stays read-only for the plan and
 * ask allowances, but a successful call writes /memories, so it must be charged (audit TL-6).
 */
export function isMutatingTool(name: string): boolean {
  return !isReadOnlyTool(name) || name === 'propose_memory_update';
}

export class ToolBudget {
  private mutations = 0;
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
    if (isMutatingTool(toolName)) this.mutations += 1;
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
