import { RUN_COMMAND_DESCRIPTION } from './tools/runCommandText';
import { CODE_MODE_TOOL_SPECS } from './tools/specs';
import { MODEL_SPAWN_ROLES } from './subagentRoles';
export type ToolRiskLevel = 'safe' | 'medium' | 'high' | 'blocked';
export type ToolPermission = 'auto' | 'approval_required' | 'blocked';


export interface RuntimeToolDefinition {
  name: string;
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
    additionalProperties?: boolean;
  };
  outputSchema?: Record<string, unknown>;
  riskLevel: ToolRiskLevel;
  permission: ToolPermission;
  timeoutMs: number;
  retryPolicy: {
    retries: number;
    retryableErrors: string[];
  };
  cancellable: boolean;
  logPolicy: 'full' | 'summary' | 'redacted';
  secretRedaction: boolean;
  observationCompression: 'none' | 'truncate' | 'summarize';
}

export class ToolRegistry {
  private readonly tools = new Map<string, RuntimeToolDefinition>();

  register(tool: RuntimeToolDefinition): void {
    this.tools.set(tool.name, tool);
  }

  get(name: string): RuntimeToolDefinition | undefined {
    return this.tools.get(name);
  }

  list(): RuntimeToolDefinition[] {
    return Array.from(this.tools.values());
  }
}

function objectSchema(
  properties: Record<string, unknown>,
  required: string[] = [],
): RuntimeToolDefinition['inputSchema'] {
  return { type: 'object', properties, required, additionalProperties: false };
}

function baseTool(
  tool: Pick<RuntimeToolDefinition, 'name' | 'description' | 'inputSchema' | 'riskLevel' | 'permission'> &
    Partial<Omit<RuntimeToolDefinition, 'name' | 'description' | 'inputSchema' | 'riskLevel' | 'permission'>>,
): RuntimeToolDefinition {
  return {
    timeoutMs: 30_000,
    retryPolicy: { retries: 0, retryableErrors: [] },
    cancellable: true,
    logPolicy: 'summary',
    secretRedaction: true,
    observationCompression: 'truncate',
    ...tool,
  };
}

export function createDefaultToolRegistry(): ToolRegistry {
  const registry = new ToolRegistry();

  registry.register(
    baseTool({
      name: 'repo_map',
      description: 'Map repository files, top directories, key configuration files, languages, frameworks, package manager, scripts, and validation surfaces before planning edits.',
      inputSchema: objectSchema({ depth: { type: 'number' }, includeHidden: { type: 'boolean' }, focus: { type: 'array', items: { type: 'string' } }, path: { type: 'string' }, budget: { type: 'number' } }),
      riskLevel: 'safe',
      permission: 'auto',
      observationCompression: 'summarize',
    }),
  );
  registry.register(
    baseTool({
      name: 'compile_diagram',
      description: 'Check Codoptic diagram source and report every problem that changes what is drawn.',
      inputSchema: objectSchema({ dsl: { type: 'string' }, path: { type: 'string' } }),
      riskLevel: 'safe',
      permission: 'auto',
    }),
  );
  registry.register(
    baseTool({
      name: 'reverse_open',
      description: 'Record a target to study and who may study it (own, open_source or authorised). Approval gated.',
      inputSchema: objectSchema({ path: { type: 'string' }, right: { type: 'string' }, words: { type: 'string' } }, ['path', 'right']),
      riskLevel: 'medium',
      permission: 'approval_required',
    }),
  );
  registry.register(
    baseTool({
      name: 'reverse_native',
      description: 'Run REA static checks on a compiled program. Approval gated.',
      inputSchema: objectSchema({ target: { type: 'string' }, command: { type: 'string' } }, ['target', 'command']),
      timeoutMs: 16 * 60_000,
      riskLevel: 'medium',
      permission: 'approval_required',
    }),
  );
  for (const name of ['reverse_inspect', 'reverse_trace', 'reverse_read', 'reverse_compare', 'reverse_spec']) {
    registry.register(
      baseTool({
        name,
        description: 'Reverse-engineering read or spec step on a recorded target. Writes only under the Codoptic state folder.',
        inputSchema: objectSchema({}),
        riskLevel: 'safe',
        permission: 'auto',
        // A large app's first read takes tens of seconds; the reader's own limit is 15 minutes.
        timeoutMs: 16 * 60_000,
      }),
    );
  }
  registry.register(
    baseTool({
      name: 'list_files',
      description: 'List project files and folders inside the active workspace.',
      inputSchema: objectSchema({ path: { type: 'string' }, recursive: { type: 'boolean' } }),
      riskLevel: 'safe',
      permission: 'auto',
    }),
  );
  registry.register(
    baseTool({
      name: 'read_file',
      description: 'Read a text file from the active workspace. Agents must read a file before proposing changes to it.',
      inputSchema: objectSchema(
        { path: { type: 'string' }, paths: { type: 'array', items: { type: 'string' } }, startLine: { type: 'number' }, endLine: { type: 'number' }, limit: { type: 'number' }, startCell: { type: 'number' }, endCell: { type: 'number' }, pages: { type: 'string' }, keep: { type: 'boolean' } },
      ),
      riskLevel: 'safe',
      permission: 'auto',
    }),
  );
  registry.register(
    baseTool({
      name: 'glob',
      description: 'Find files by name pattern (for example "src/**/*.test.ts"), newest first.',
      inputSchema: objectSchema({ pattern: { type: 'string' }, path: { type: 'string' }, limit: { type: 'number' }, offset: { type: 'number' } }, ['pattern']),
      riskLevel: 'safe',
      permission: 'auto',
    }),
  );
  registry.register(
    baseTool({
      name: 'search_text',
      description: 'Search text across files in the active workspace, returning match locations and nearby context. Use this before refactors to find file names, imports, exports, call sites, and other references that must be updated.',
      // The same properties the model is offered (tools/specs.ts), so the two never disagree about what is accepted.
      inputSchema: objectSchema(
        {
          query: { type: 'string' },
          path: { type: 'string' },
          glob: { type: 'string' },
          contextLines: { type: 'number' },
          mode: { type: 'string', enum: ['files', 'content', 'count'] },
          caseSensitive: { type: 'boolean' },
          fixedStrings: { type: 'boolean' },
          multiline: { type: 'boolean' },
          fileType: { type: 'string' },
          headLimit: { type: 'number' },
          offset: { type: 'number' },
        },
        ['query'],
      ),
      riskLevel: 'safe',
      permission: 'auto',
      observationCompression: 'summarize',
    }),
  );
  registry.register(
    baseTool({
      name: 'dependency_trace',
      description: 'Trace imports, exports, related files, and unresolved edges around selected implementation surfaces. Use this after a file move or rename to find every importer, re-export, and downstream usage that needs repair.',
      inputSchema: objectSchema({ paths: { type: 'array', items: { type: 'string' } }, direction: { type: 'string' } }, ['paths']),
      riskLevel: 'safe',
      permission: 'auto',
      observationCompression: 'summarize',
    }),
  );
  registry.register(
    baseTool({
      name: 'lsp',
      description: 'Ask the language server for a symbol\'s definition, references, implementations, callers, hover text, a file\'s symbols, or a rename plan (positions are 1-based).',
      inputSchema: objectSchema({ operation: { type: 'string' }, path: { type: 'string' }, symbol: { type: 'string' }, line: { type: 'number' }, column: { type: 'number' }, new_name: { type: 'string' }, apply: { type: 'boolean' }, query: { type: 'string' } }, ['operation', 'path']),
      riskLevel: 'safe',
      permission: 'auto',
      observationCompression: 'summarize',
    }),
  );
  registry.register(
    baseTool({
      name: 'validation_strategy',
      description: 'Detect typecheck, lint, test, build, format, and preview commands for the current stack before implementation starts.',
      inputSchema: objectSchema({ changedPaths: { type: 'array', items: { type: 'string' } } }),
      riskLevel: 'safe',
      permission: 'auto',
      observationCompression: 'none',
    }),
  );
  registry.register(
    baseTool({
      name: 'risk_assessment',
      description: 'Classify edit risk, blast radius, approval gates, rollback expectations, and validation requirements.',
      inputSchema: objectSchema({ intents: { type: 'array', items: { type: 'string' } }, paths: { type: 'array', items: { type: 'string' } } }),
      riskLevel: 'safe',
      permission: 'auto',
      observationCompression: 'none',
    }),
  );
  registry.register(
    baseTool({
      name: 'git_status',
      description: 'Read git branch and changed-file state.',
      inputSchema: objectSchema({}),
      riskLevel: 'safe',
      permission: 'auto',
    }),
  );
  registry.register(
    baseTool({
      name: 'git_diff',
      description: 'Read the current workspace diff.',
      inputSchema: objectSchema({ path: { type: 'string' } }),
      riskLevel: 'safe',
      permission: 'auto',
    }),
  );
  registry.register(
    baseTool({
      name: 'git_blame',
      description: 'Read who last changed each line of a tracked file.',
      inputSchema: objectSchema({ path: { type: 'string' }, start_line: { type: 'number' }, end_line: { type: 'number' } }, ['path']),
      riskLevel: 'safe',
      permission: 'auto',
    }),
  );
  registry.register(
    baseTool({
      name: 'git_log',
      description: 'Read recent commits, optionally for one path.',
      inputSchema: objectSchema({ path: { type: 'string' }, limit: { type: 'number' } }),
      riskLevel: 'safe',
      permission: 'auto',
    }),
  );
  registry.register(
    baseTool({
      name: 'git_show',
      description: 'Read one commit, optionally for one path.',
      inputSchema: objectSchema({ ref: { type: 'string' }, path: { type: 'string' }, keep: { type: 'boolean' } }),
      riskLevel: 'safe',
      permission: 'auto',
    }),
  );
  registry.register(
    baseTool({
      name: 'worktree_list',
      description: 'List the git worktrees of this repository.',
      inputSchema: objectSchema({}),
      riskLevel: 'safe',
      permission: 'auto',
    }),
  );
  registry.register(
    baseTool({
      name: 'knowledge_graph',
      description: 'Read the cached project knowledge graph.',
      inputSchema: objectSchema({ path: { type: 'string' } }),
      riskLevel: 'safe',
      permission: 'auto',
    }),
  );
  registry.register(
    baseTool({
      name: 'research_web',
      description: 'Fetch and summarize current web pages or GitHub repository metadata for up-to-date documentation, best practices, and OSS project research. Network use is explicit and opt-in.',
      inputSchema: objectSchema({
        queries: { type: 'array', items: { type: 'string' } },
        urls: { type: 'array', items: { type: 'string' } },
        githubRepo: { type: 'string' },
        useBrowser: { type: 'boolean' },
        maxResults: { type: 'number' },
        maxChars: { type: 'number' },
      }),
      riskLevel: 'safe',
      permission: 'auto',
      timeoutMs: 90_000,
      observationCompression: 'summarize',
    }),
  );
  registry.register(
    baseTool({
      name: 'harness_context',
      description: 'Audit agent instruction files, pack repository context with Repomix when installed, or fetch versioned library docs with Context7 when installed.',
      inputSchema: objectSchema({
        mode: { type: 'string', enum: ['audit', 'pack', 'docs'] },
        library: { type: 'string' },
        query: { type: 'string' },
        maxChars: { type: 'number' },
      }),
      riskLevel: 'safe',
      permission: 'auto',
      timeoutMs: 120_000,
      observationCompression: 'summarize',
    }),
  );
  registry.register(
    baseTool({
      name: 'scan_code_quality',
      description: 'Run optional quality scanners for bugs, structural patterns, duplication, and secrets through Semgrep, ast-grep, jscpd/cpd, and Gitleaks when installed.',
      inputSchema: objectSchema({
        mode: { type: 'string', enum: ['all', 'semgrep', 'ast-grep', 'duplication', 'secrets'] },
        pattern: { type: 'string' },
        lang: { type: 'string' },
        maxChars: { type: 'number' },
      }),
      riskLevel: 'safe',
      permission: 'auto',
      timeoutMs: 180_000,
      logPolicy: 'redacted',
      observationCompression: 'summarize',
    }),
  );
  registry.register(
    baseTool({
      name: 'run_validation_matrix',
      description: 'Detect and run stack-specific validation commands across Node, Python, Go, and Rust after implementation work.',
      inputSchema: objectSchema({
        scope: { type: 'string', enum: ['all', 'node', 'python', 'go', 'rust'] },
        changedPaths: { type: 'array', items: { type: 'string' } },
        dryRun: { type: 'boolean' },
        timeoutMs: { type: 'number' },
      }),
      riskLevel: 'medium',
      permission: 'approval_required',
      timeoutMs: 240_000,
      logPolicy: 'redacted',
      observationCompression: 'summarize',
    }),
  );
  registry.register(
    baseTool({
      name: 'edit_file',
      description: 'Replace exact text in one existing file. old_string must occur once; the change is checked for syntax and can be undone.',
      inputSchema: objectSchema(
        {
          path: { type: 'string' },
          old_string: { type: 'string' },
          new_string: { type: 'string' },
          replace_all: { type: 'boolean' },
        },
        ['path', 'old_string', 'new_string'],
      ),
      riskLevel: 'medium',
      permission: 'approval_required',
      timeoutMs: 60_000,
      observationCompression: 'summarize',
    }),
  );
  registry.register(
    baseTool({
      name: 'edit_notebook',
      description: 'Change one cell of a Jupyter notebook. Cells are numbered from 0, as read_file shows them.',
      inputSchema: objectSchema(
        {
          path: { type: 'string' },
          do: { type: 'string' },
          cell: { type: 'integer' },
          cell_id: { type: 'string' },
          source: { type: 'string' },
          cellType: { type: 'string' },
        },
        ['path'],
      ),
      riskLevel: 'medium',
      permission: 'approval_required',
      timeoutMs: 60_000,
      observationCompression: 'summarize',
    }),
  );
  registry.register(
    baseTool({
      name: 'create_files',
      description: 'Create files, including parent directories, or replace or append to a file this run has read, through checkpointed reviewable diffs.',
      inputSchema: objectSchema(
        {
          files: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                path: { type: 'string' },
                content: { type: 'string' },
                reason: { type: 'string' },
                append: { type: 'boolean' },
                copyFrom: { type: 'string' },
              },
              required: ['path', 'content', 'reason'],
            },
          },
          complete: { type: 'boolean' },
        },
        ['files'],
      ),
      riskLevel: 'medium',
      permission: 'approval_required',
      timeoutMs: 60_000,
      observationCompression: 'summarize',
    }),
  );
  registry.register(
    baseTool({
      name: 'create_directory',
      description: 'Create an intentionally empty directory. Defaults to creating a tracked .gitkeep through the reviewable patch pipeline; trackInGit=false creates only a local directory.',
      inputSchema: objectSchema({ path: { type: 'string' }, reason: { type: 'string' }, trackInGit: { type: 'boolean' } }, ['path']),
      riskLevel: 'medium',
      permission: 'approval_required',
      timeoutMs: 60_000,
      observationCompression: 'summarize',
    }),
  );
  registry.register(
    baseTool({
      name: 'propose_patch',
      description: 'Create a reviewable patch proposal with file-level before/after content, unified diff, explanation, and validation intent. Does not write to disk.',
      inputSchema: objectSchema(
        {
          files: { type: 'array', items: { type: 'object' } },
          explanation: { type: 'string' },
          validationCommands: { type: 'array', items: { type: 'string' } },
        },
        ['files', 'explanation'],
      ),
      riskLevel: 'medium',
      permission: 'approval_required',
      timeoutMs: 60_000,
      observationCompression: 'summarize',
    }),
  );
  registry.register(
    baseTool({
      name: 'apply_patch',
      description: 'Apply an approved patch proposal to the active workspace after checkpoint creation and conflict checking.',
      inputSchema: objectSchema({ patchId: { type: 'string' } }, ['patchId']),
      riskLevel: 'medium',
      permission: 'approval_required',
      timeoutMs: 60_000,
    }),
  );
  registry.register(
    baseTool({
      name: 'restore_checkpoint',
      description: 'Restore a previously created checkpoint and rewind all files captured by that checkpoint.',
      inputSchema: objectSchema({ checkpointRef: { type: 'string' }, reason: { type: 'string' } }, ['checkpointRef']),
      riskLevel: 'medium',
      permission: 'approval_required',
      timeoutMs: 60_000,
    }),
  );
  registry.register(
    baseTool({
      name: 'run_command',
      description: RUN_COMMAND_DESCRIPTION,
      inputSchema: objectSchema(
        {
          command: { type: 'string', description: 'The shell command line, e.g. "npm test 2>&1" or "git log --oneline -15".' },
          description: { type: 'string', description: 'Five to ten words on what this does, shown to the user.' },
          cwd: { type: 'string', description: 'Folder to run in, relative to the project root (default: root).' },
          timeoutMs: { type: 'number', description: 'Default 120000, max 600000.' },
          background: { type: 'boolean', description: 'Run without waiting (dev servers, watchers); read output with job_output.' },
          force: { type: 'boolean', description: 'Run a check again even though no file changed since it last passed here.' },
          escalateSandbox: { type: 'boolean', description: 'Only after a SANDBOX_DENIED result: run this one command outside the shell sandbox.' },
        },
        ['command'],
      ),
      riskLevel: 'medium',
      permission: 'approval_required',
      timeoutMs: 120_000,
      logPolicy: 'redacted',
    }),
  );
  registry.register(
    baseTool({
      name: 'run_script',
      description: 'Run a short JavaScript script that makes several tool calls and returns only what matters.',
      inputSchema: objectSchema({ code: { type: 'string' }, description: { type: 'string' } }, ['code']),
      // The script reaches nothing by itself: every call it makes asks for its own permission.
      riskLevel: 'safe',
      permission: 'auto',
    }),
  );
  registry.register(
    baseTool({
      name: 'job_output',
      description: 'Read new output from a background job started with run_command background:true, and whether it is still running.',
      inputSchema: objectSchema({
        jobId: { type: 'string' },
        filter: { type: 'string', description: 'Optional regex; only matching lines are returned.' },
        wait: { type: 'boolean', description: 'Wait for new output or for the job to end, up to timeoutMs, before reading.' },
        timeoutMs: { type: 'number', description: 'With wait: how long to wait. Default 60000, max 600000.' },
      }, ['jobId']),
      riskLevel: 'safe',
      permission: 'auto',
      timeoutMs: 610_000,
    }),
  );
  registry.register(
    baseTool({
      name: 'job_list',
      description: 'List the background jobs this run started, with whether each is running or how it ended.',
      inputSchema: objectSchema({}, []),
      riskLevel: 'safe',
      permission: 'auto',
      timeoutMs: 10_000,
    }),
  );
  // These ask for themselves (runsTools.ts): what is asked depends on the action, and Full Access asks nothing.
  for (const [name, description, riskLevel] of [
    ['list_runs', 'List the other runs on this Mac.', 'safe'], ['read_run', 'Read where another run stands.', 'safe'], ['message_run', 'Write to another run.', 'safe'],
    ['start_run', 'Start another run.', 'medium'], ['manage_schedule', 'List, make or delete scheduled runs.', 'medium'],
  ] as const) registry.register(baseTool({ name, description, inputSchema: CODE_MODE_TOOL_SPECS.find((spec) => spec.name === name)!.inputSchema as ReturnType<typeof objectSchema>, riskLevel, permission: 'auto', timeoutMs: 120_000 }));
  registry.register(
    baseTool({
      name: 'wait_for',
      description: 'Wait for a time, a background job, a file or another run. A long wait ends the turn, and the conversation wakes by itself.',
      inputSchema: objectSchema({ reason: { type: 'string' }, minutes: { type: 'number' }, at: { type: 'string' }, jobId: { type: 'string' }, pattern: { type: 'string' }, path: { type: 'string' }, runId: { type: 'string' }, checks: { type: 'string' }, address: { type: 'string' }, expect: { type: 'string' }, cancel: { type: 'boolean' } }, ['reason']),
      riskLevel: 'safe',
      permission: 'auto',
      timeoutMs: 300_000,
    }),
  );
  registry.register(
    baseTool({
      name: 'monitor',
      description: CODE_MODE_TOOL_SPECS.find((spec) => spec.name === 'monitor')!.description,
      inputSchema: CODE_MODE_TOOL_SPECS.find((spec) => spec.name === 'monitor')!.inputSchema as ReturnType<typeof objectSchema>,
      riskLevel: 'safe',
      permission: 'auto',
      timeoutMs: 30_000,
    }),
  );
  registry.register(
    baseTool({
      name: 'tell_person',
      description: CODE_MODE_TOOL_SPECS.find((spec) => spec.name === 'tell_person')!.description,
      inputSchema: CODE_MODE_TOOL_SPECS.find((spec) => spec.name === 'tell_person')!.inputSchema as ReturnType<typeof objectSchema>,
      riskLevel: 'safe',
      permission: 'auto',
      timeoutMs: 30_000,
    }),
  );
  registry.register(
    baseTool({
      name: 'loop_journal',
      description: CODE_MODE_TOOL_SPECS.find((spec) => spec.name === 'loop_journal')!.description,
      inputSchema: CODE_MODE_TOOL_SPECS.find((spec) => spec.name === 'loop_journal')!.inputSchema as ReturnType<typeof objectSchema>,
      riskLevel: 'safe',
      permission: 'auto',
      timeoutMs: 30_000,
    }),
  );
  registry.register(
    baseTool({
      name: 'job_kill',
      description: 'Stop a background job started with run_command background:true.',
      inputSchema: objectSchema({ jobId: { type: 'string' } }, ['jobId']),
      riskLevel: 'medium',
      permission: 'auto',
      timeoutMs: 10_000,
    }),
  );
  for (const tool of [
    {
      name: 'terminal_start',
      description: 'Start an interactive PTY terminal session in the workspace for REPLs, dev servers, prompts, and long-running commands.',
      inputSchema: objectSchema({ cwd: { type: 'string' }, cols: { type: 'number' }, rows: { type: 'number' } }),
    },
    {
      name: 'terminal_write',
      description: 'Write stdin bytes to an existing interactive terminal session.',
      inputSchema: objectSchema({ sessionId: { type: 'string' }, data: { type: 'string' } }, ['sessionId', 'data']),
    },
    {
      name: 'terminal_read',
      description: 'Read buffered output from an interactive terminal session without closing it.',
      inputSchema: objectSchema({ sessionId: { type: 'string' }, maxChars: { type: 'number' }, clear: { type: 'boolean' } }, ['sessionId']),
    },
    {
      name: 'terminal_wait',
      description: 'Wait until a terminal session exits or its output matches a regex pattern.',
      inputSchema: objectSchema({ sessionId: { type: 'string' }, pattern: { type: 'string' }, timeoutMs: { type: 'number' } }, ['sessionId']),
    },
    {
      name: 'terminal_signal',
      description: 'Send SIGINT, SIGTERM, or SIGKILL to an interactive terminal session.',
      inputSchema: objectSchema({ sessionId: { type: 'string' }, signal: { type: 'string' } }, ['sessionId']),
    },
    {
      name: 'terminal_close',
      description: 'Close an interactive terminal session and release the PTY.',
      inputSchema: objectSchema({ sessionId: { type: 'string' } }, ['sessionId']),
    },
  ]) {
    registry.register(
      baseTool({
        ...tool,
        riskLevel: 'medium',
        permission: 'approval_required',
        timeoutMs: 120_000,
        logPolicy: 'redacted',
      }),
    );
  }
  registry.register(
    baseTool({
      name: 'read_artifact',
      description: 'Read a bounded line range from a stored terminal, validation, grep, docs, or large-file artifact instead of injecting the full output into context.',
      inputSchema: objectSchema({ artifactId: { type: 'string' }, path: { type: 'string' }, startLine: { type: 'number' }, endLine: { type: 'number' } }, ['path', 'startLine', 'endLine']),
      riskLevel: 'safe',
      permission: 'auto',
      observationCompression: 'none',
    }),
  );
  registry.register(
    baseTool({
      name: 'grep_artifact',
      description: 'Search inside a stored artifact without loading the full artifact into the agent context.',
      inputSchema: objectSchema({ artifactId: { type: 'string' }, path: { type: 'string' }, pattern: { type: 'string' }, contextLines: { type: 'number' } }, ['path', 'pattern']),
      riskLevel: 'safe',
      permission: 'auto',
      observationCompression: 'summarize',
    }),
  );
  registry.register(
    baseTool({
      name: 'list_memories',
      description: 'List durable project memory files under /memories. Memory files store user preferences, project context, research notes, and decisions across conversations.',
      inputSchema: objectSchema({}),
      riskLevel: 'safe',
      permission: 'auto',
      observationCompression: 'none',
    }),
  );
  registry.register(
    baseTool({
      name: 'read_memory',
      description: 'Read a durable project memory file from /memories without loading unrelated repository files.',
      inputSchema: objectSchema({ path: { type: 'string' } }, ['path']),
      riskLevel: 'safe',
      permission: 'auto',
      observationCompression: 'none',
    }),
  );
  registry.register(
    baseTool({
      name: 'propose_memory_update',
      description: 'Save a durable project memory under /memories. Follows the autonomy gate (may ask the user first) and the result says whether it was saved; read-only modes only record a proposal.',
      inputSchema: objectSchema({ path: { type: 'string' }, content: { type: 'string' }, reason: { type: 'string' } }, ['path', 'content', 'reason']),
      riskLevel: 'safe',
      permission: 'auto',
      observationCompression: 'summarize',
    }),
  );
  registry.register(
    baseTool({
      name: 'search_sessions',
      description: 'Search earlier runs of this project for how something was solved. Read-only; returns dated excerpts with session and run ids, marked as past records.',
      inputSchema: objectSchema({ query: { type: 'string' }, limit: { type: 'number' } }, ['query']),
      riskLevel: 'safe',
      permission: 'auto',
      observationCompression: 'none',
    }),
  );
  registry.register(
    baseTool({
      name: 'spawn_subagent',
      description: `Spawn an isolated temporary subagent with a blank context window for ${MODEL_SPAWN_ROLES.join(', ')} roles.`,
      inputSchema: objectSchema(
        {
          role: { type: 'string' },
          agent: { type: 'string' },
          task: { type: 'string' },
          allowedTools: { type: 'array', items: { type: 'string' } },
          disallowedTools: { type: 'array', items: { type: 'string' } },
          isolation: { type: 'string', enum: ['worktree'] },
          files: { type: 'array', items: { type: 'string' } },
          continue: { type: 'string' },
          readOnly: { type: 'boolean' },
          background: { type: 'boolean' },
          timeout_seconds: { type: 'number' },
        },
        ['task'],
      ),
      riskLevel: 'safe',
      permission: 'auto',
      timeoutMs: 180_000,
      observationCompression: 'summarize',
    }),
  );
  // Background helpers: waiting only reads, and a message or a stop changes no file.
  registry.register(
    baseTool({
      name: 'wait_subagents',
      description: 'Wait for background helpers and collect their reports.',
      inputSchema: objectSchema({ ids: { type: 'array', items: { type: 'string' } }, mode: { type: 'string' }, timeout_seconds: { type: 'number' } }, []),
      riskLevel: 'safe',
      permission: 'auto',
      observationCompression: 'summarize',
    }),
  );
  registry.register(
    baseTool({
      name: 'message_subagent',
      description: 'Send a running background helper a note.',
      inputSchema: objectSchema({ id: { type: 'string' }, text: { type: 'string' } }, ['id', 'text']),
      riskLevel: 'safe',
      permission: 'auto',
      observationCompression: 'none',
    }),
  );
  registry.register(
    baseTool({
      name: 'stop_subagent',
      description: 'Stop a running background helper.',
      inputSchema: objectSchema({ id: { type: 'string' } }, ['id']),
      riskLevel: 'safe',
      permission: 'auto',
      observationCompression: 'none',
    }),
  );
  registry.register(
    baseTool({
      name: 'browser_preview_check',
      description: 'Open a browser preview with Playwright, capture console/network output, and persist an initial screenshot artifact for UI validation.',
      inputSchema: objectSchema({ url: { type: 'string' }, scenario: { type: 'string' }, width: { type: 'number' }, height: { type: 'number' } }, ['url', 'scenario']),
      riskLevel: 'medium',
      permission: 'approval_required',
      timeoutMs: 120_000,
      observationCompression: 'summarize',
    }),
  );
  for (const tool of [
    ['browser_open', 'Open a Playwright browser session for a URL and capture an initial screenshot.', { url: { type: 'string' }, width: { type: 'number' }, height: { type: 'number' } }, ['url']],
    ['browser_click', 'Click an element in a browser session by selector.', { sessionId: { type: 'string' }, selector: { type: 'string' } }, ['sessionId', 'selector']],
    ['browser_type', 'Fill an input element in a browser session by selector.', { sessionId: { type: 'string' }, selector: { type: 'string' }, text: { type: 'string' } }, ['sessionId', 'selector', 'text']],
    ['browser_scroll', 'Scroll a browser session by pixel delta.', { sessionId: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' } }, ['sessionId']],
    ['browser_screenshot', 'Capture and persist a screenshot artifact from a browser session.', { sessionId: { type: 'string' }, label: { type: 'string' } }, ['sessionId']],
    ['browser_eval', 'Evaluate a bounded JavaScript expression in the page context and return the stringified result.', { sessionId: { type: 'string' }, expression: { type: 'string' } }, ['sessionId', 'expression']],
    ['browser_console', 'Read collected console messages and network errors from a browser session.', { sessionId: { type: 'string' } }, ['sessionId']],
    ['browser_close', 'Close a browser session.', { sessionId: { type: 'string' } }, ['sessionId']],
  ] as const) {
    registry.register(
      baseTool({
        name: tool[0],
        description: tool[1],
        inputSchema: objectSchema(tool[2], [...tool[3]]),
        riskLevel: 'medium',
        permission: 'approval_required',
        timeoutMs: 120_000,
        observationCompression: 'summarize',
      }),
    );
  }

  registry.register(
    baseTool({
      name: 'user_browser',
      description: "Read and use web pages in the person's own signed-in browser.",
      inputSchema: objectSchema({
        action: { type: 'string' }, url: { type: 'string' }, tab: { type: 'number' }, ref: { type: 'string' }, text: { type: 'string' }, enter: { type: 'boolean' },
        key: { type: 'string' }, query: { type: 'string' }, offset: { type: 'number' }, amount: { type: 'number' }, browser: { type: 'string' },
        to: { type: 'string' }, path: { type: 'string' }, width: { type: 'number' }, height: { type: 'number' },
        fields: { type: 'array' }, x: { type: 'number' }, y: { type: 'number' }, accept: { type: 'boolean' }, sideways: { type: 'boolean' },
      }, ['action']),
      riskLevel: 'medium',
      // Reading is free. The handler itself asks before every click and typed text, whatever the level.
      permission: 'auto',
      timeoutMs: 120_000,
      observationCompression: 'none',
    }),
  );
  registry.register(
    baseTool({
      name: 'computer',
      description: 'Look at and use other apps on this Mac, each allowed by the person.',
      inputSchema: objectSchema({
        action: { type: 'string' }, app: { type: 'string' }, ref: { type: 'string' }, text: { type: 'string' }, replace: { type: 'boolean' }, key: { type: 'string' }, path: { type: 'string' },
        amount: { type: 'number' }, x: { type: 'number' }, y: { type: 'number' }, twice: { type: 'boolean' }, query: { type: 'string' }, offset: { type: 'number' },
      }, ['action']),
      riskLevel: 'high',
      // The handler asks once for each app and conversation, whatever the level.
      permission: 'auto',
      timeoutMs: 120_000,
      observationCompression: 'none',
    }),
  );
  for (const name of ['web_search', 'fetch_url', 'deep_research', 'semantic_search', 'analyze_image', 'ocr_document', 'decide', 'research_followup', 'research_report']) {
    registry.register(
      baseTool({
        name,
        description: `FreeRouter-backed read-only tool: ${name}.`,
        inputSchema: objectSchema({}),
        riskLevel: 'safe',
        permission: 'auto',
        // A research run reads many pages and writes several model steps; an hour is the deadline, not an estimate.
        timeoutMs: name === 'deep_research' || name === 'research_followup' ? 12 * 3_600_000 : name === 'research_report' ? 30_000 : 120_000,
        retryPolicy: { retries: 1, retryableErrors: ['429', '503', '504'] },
        observationCompression: 'truncate',
      }),
    );
  }
  for (const name of ['image_gen', 'generate_image']) {
    registry.register(
      baseTool({
        name,
        description: 'Make a picture (PNG, JPEG or WebP) from words or from reference pictures and save it in the workspace. generate_image is the old name.',
        inputSchema: objectSchema({ prompt: { type: 'string' }, path: { type: 'string' }, model: { type: 'string' }, size: { type: 'string' }, count: { type: 'number' }, reference_paths: { type: 'array' } }, ['prompt', 'path']),
        riskLevel: 'medium',
        permission: 'approval_required',
        timeoutMs: 180_000,
      }),
    );
  }
  registry.register(
    baseTool({
      name: 'generate_image',
      description: 'Generate a JPEG with FreeRouter (Cloudflare FLUX) and save it in the workspace.',
      inputSchema: objectSchema({ prompt: { type: 'string' }, path: { type: 'string' }, model: { type: 'string' }, size: { type: 'string' } }, ['prompt', 'path']),
      riskLevel: 'medium',
      permission: 'approval_required',
      timeoutMs: 120_000,
    }),
  );
  registry.register(
    baseTool({
      name: 'read_document',
      description: 'Read a Word, PowerPoint, Excel or PDF file in the workspace as text, with slide, paragraph, cell or page locators.',
      inputSchema: objectSchema({ path: { type: 'string' }, sheet: { type: 'string' }, range: { type: 'string' }, pages: { type: 'string' } }, ['path']),
      riskLevel: 'safe',
      permission: 'auto',
      observationCompression: 'truncate',
    }),
  );
  registry.register(
    baseTool({
      name: 'make_document',
      description: 'Make a deck, report, poster or sheet, check one, edit a Word, PowerPoint or Excel file into a new copy, or convert a file. Writes a new file, so it needs approval.',
      inputSchema: objectSchema({ action: { type: 'string' }, name: { type: 'string' }, path: { type: 'string' }, document: { type: 'object' }, ops: { type: 'array' }, track: { type: 'boolean' }, page: { type: 'number' }, replacement: { type: 'object' } }, ['action']),
      riskLevel: 'medium',
      permission: 'approval_required',
      timeoutMs: 120_000,
    }),
  );
  // Names the specs offer but this registry did not hold. An unregistered name is now denied (toolExecutor.decide),
  // so each one needs an explicit entry. The input schema lives in tools/specs.ts, which imports this module, so
  // the entry carries only the permission record and a permissive placeholder schema (audit Phase 0).
  const placeholder = objectSchema({});
  // read_lints runs the project's own lint and types, and a commit or a push runs its hooks: their limits are above the commands' own (vcsTools.ts).
  const entries: Array<Pick<RuntimeToolDefinition, 'name' | 'description' | 'riskLevel' | 'permission'> & Partial<RuntimeToolDefinition>> = [
    { name: 'attempt_completion', description: 'Finish the run with a summary. Handled by the agent loop.', riskLevel: 'safe', permission: 'auto' },
    { name: 'tool_search', description: 'Search the tool catalogue for tools that are not loaded yet. Lists names only, twenty MCP tools at a time: pass offset to see the next page.', riskLevel: 'safe', permission: 'auto' },
    { name: 'propose_number_goal', description: 'Show a measure card for a number a command prints. Changes nothing; the person presses Start on it.', riskLevel: 'safe', permission: 'auto' },
    { name: 'suggest_app', description: 'Suggest that the person connect an app they have not connected yet. Shows a card; connects nothing.', riskLevel: 'safe', permission: 'auto' },
    { name: 'write_plan_artifact', description: 'Write the plan artifact for this run and pause for the user.', riskLevel: 'safe', permission: 'auto' },
    { name: 'record_verdict', description: 'Record the critic verdict as a structured result. Only the critic role is offered it.', riskLevel: 'safe', permission: 'auto' },
    { name: 'report_findings', description: 'Report what a code reviewer found. Only a reviewer is offered it.', riskLevel: 'safe', permission: 'auto' },
    { name: 'rule_on_findings', description: 'Say which reported findings are real. Only the checker of a code review is offered it.', riskLevel: 'safe', permission: 'auto' },
    { name: 'record_decision', description: 'Record a decision or open question in the mission record (project state folder, not the repository).', riskLevel: 'safe', permission: 'auto' },
    { name: 'mission', description: 'Read or add to the mission document of a long piece of work, or start one.', riskLevel: 'safe', permission: 'auto' },
    { name: 'todo_write', description: 'Write the task list for this run.', riskLevel: 'safe', permission: 'auto' },
    { name: 'todo_update', description: 'Update one task on the list.', riskLevel: 'safe', permission: 'auto' },
    { name: 'todo_claim', description: 'Claim one open task on the list (helpers only).', riskLevel: 'safe', permission: 'auto' },
    { name: 'tell_main', description: 'Tell the main agent a question, blocker or finding while a helper works (helpers only).', riskLevel: 'safe', permission: 'auto' },
    { name: 'team_message', description: 'Send a message to another helper on this run (helpers only).', riskLevel: 'safe', permission: 'auto' },
    { name: 'declare_work', description: 'Declare the kind of work, its requirements and reproduction command.', riskLevel: 'safe', permission: 'auto' },
    { name: 'mark_requirement', description: 'Mark a requirement met with evidence, or not applicable with a reason.', riskLevel: 'safe', permission: 'auto' },
    { name: 'read_skill', description: 'Read the full text of a skill from the skill index.', riskLevel: 'safe', permission: 'auto' },
    { name: 'propose_work_graph', description: 'Propose a work graph for review. Nothing runs from it.', riskLevel: 'safe', permission: 'auto' },
    { name: 'consult_advisor', description: 'Ask a second model for advice. Sends the question out of the workspace.', riskLevel: 'medium', permission: 'auto' },
    { name: 'read_lints', description: 'Read lint diagnostics for the workspace.', riskLevel: 'safe', permission: 'auto', timeoutMs: 16 * 60_000 },
    { name: 'git_commit', description: "Commit this conversation's own changes, with a message that matches recent commits (git_log). Files it did not change are left out and named back. Pass files to commit named files. Never skip hooks or force-push.", riskLevel: 'high', permission: 'approval_required', timeoutMs: 11 * 60_000 },
    { name: 'worktree_create', description: 'Make a detached git worktree of this repository.', riskLevel: 'high', permission: 'approval_required' },
    { name: 'worktree_remove', description: 'Remove a git worktree this project made.', riskLevel: 'high', permission: 'approval_required' },
    { name: 'worktree_enter', description: 'Move this run into a worktree it made.', riskLevel: 'high', permission: 'approval_required' },
    { name: 'worktree_leave', description: 'Return this run to the folder it left when it entered a worktree.', riskLevel: 'high', permission: 'approval_required' },
    { name: 'session_move', description: 'Move this run into a worktree of this project, or back to the folder it left.', riskLevel: 'high', permission: 'approval_required' },
    { name: 'session_rename', description: 'Name this conversation.', riskLevel: 'safe', permission: 'auto' },
    { name: 'simulator_screenshot', description: 'Take a picture of the booted iOS Simulator.', riskLevel: 'safe', permission: 'auto' },
    { name: 'create_pull_request', description: 'Open a pull request for the current branch.', riskLevel: 'high', permission: 'approval_required', timeoutMs: 13 * 60_000 },
    { name: 'pull_request_status', description: 'Read a pull request: checks, merge conflicts and review threads.', riskLevel: 'safe', permission: 'auto' },
    { name: 'check_logs', description: 'Read the failing steps of a GitHub Actions run.', riskLevel: 'safe', permission: 'auto' },
    { name: 'reply_to_review', description: 'Reply in a pull request review thread on GitHub.', riskLevel: 'high', permission: 'approval_required' },
    { name: 'merge_branch', description: 'Merge a branch into the checked-out branch.', riskLevel: 'high', permission: 'approval_required' },
    { name: 'merge_state', description: 'Show, finish or cancel the merge that is open in the project.', riskLevel: 'high', permission: 'approval_required' },
    { name: 'exit_plan_mode', description: 'Leave plan mode so implementation tools are available.', riskLevel: 'medium', permission: 'approval_required' },
    { name: 'ask_clarifying_questions', description: 'Ask the user a question before continuing.', riskLevel: 'safe', permission: 'auto' },
    { name: 'load_tools', description: 'Load on-demand tools into this run.', riskLevel: 'safe', permission: 'auto' },
  ];
  for (const entry of entries) {
    if (!registry.get(entry.name)) registry.register(baseTool({ inputSchema: placeholder, ...entry }));
  }
  return registry;
}
