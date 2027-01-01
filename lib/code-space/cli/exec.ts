/**
 * Headless runs (parity: `claude -p`, `codex exec`, `opencode run`).
 *
 * `codoptic exec "<prompt>"` sends one prompt to a running Codoptic server and prints the result, so a script or a CI
 * job can use the agent. It is a thin client over the same /api/code-space/agent stream the browser uses, so the
 * runtime, the permission rules, the sandbox and the snapshots all apply unchanged. With --no-server the same calls
 * are answered in this process (inProcessFetch.ts), so no server has to be started.
 *
 * No one can answer an approval in a headless run. By default each approval is declined at once, with a reason the agent
 * reads as the refusal, so the run goes on without that step; the command then exits with code 3 and names what was
 * declined. A question gets one answer that tells the agent nobody is there. A project's permission rules and `--autonomy`
 * decide what runs without asking.
 *
 * Exit codes: 0 completed, 1 failed, 130 cancelled, 2 usage error, 3 an approval was declined, 4 server unreachable
 * or refused the request, 5 a question was asked again after the default answer, 124 timed out.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { approvalHoldsRun, untrustedKind } from '../approvalKinds';
import { IN_PROCESS_ORIGIN } from './inProcessFetch';
import { jsonSchemaProblem, parseResultJson } from './jsonSchema';

export const EXIT = { ok: 0, failed: 1, usage: 2, approval: 3, connection: 4, question: 5, cancelled: 130, timeout: 124 } as const;

export type OutputFormat = 'text' | 'json' | 'stream-json';
export type Mode = 'ask' | 'plan' | 'code';
export type OnApproval = 'fail' | 'wait';

export interface ExecOptions {
  prompt: string;
  cwd: string;
  mode: Mode;
  autonomy?: string;
  outputFormat: OutputFormat;
  model?: string;
  provider?: string;
  baseUrl: string;
  sessionId: string;
  /** Use the session this folder's last command used (`--continue`); the command resolves it, because it needs the folder's record. */
  continueLast: boolean;
  /** True when --session or --resume named the id. */
  sessionNamed: boolean;
  /** --max-tool-calls: the most changes the run may make. None unless given. */
  maxToolCalls?: number;
  timeoutSeconds: number;
  onApproval: OnApproval;
  verbose: boolean;
  /** Record trust for the folder's instruction files when the server asks, so the next run loads them. Never for hooks or MCP servers. */
  trustWorkspace: boolean;
  /** Run in this process with no server (--no-server). Used by CI, where nothing else is running. */
  noServer: boolean;
  /** Folders besides the project the run may read and edit (`--add-dir`, repeatable). */
  extraDirs: string[];
  /** Run in the project's own git worktree (`--worktree`). */
  worktree: boolean;
  /** `--json-schema` as given: JSON text, or a file that holds it. */
  jsonSchemaRaw?: string;
  /** The schema after it was read, set by the command before the run. */
  jsonSchema?: Record<string, unknown>;
}

export type ParseResult = { ok: true; options: ExecOptions } | { ok: false; error: string } | { ok: false; help: true };

export const USAGE = `Usage: codoptic exec [options] "<prompt>"
       echo "<prompt>" | codoptic exec [options] -
       codoptic sessions [--all] [--json] [--cwd <dir>]   List earlier sessions, newest first
       codoptic rewind [run-id] [--yes] [--json]          Show, then with --yes undo, what the last run changed
       codoptic mcp [--root <dir>]                        Serve the diagram and run tools to another agent over stdio
       codoptic runs [--json]                             What runs, waits for you, or finished lately, across projects
       codoptic follow [run] [--base-url <url>]           Follow a run live; Ctrl-C leaves it running
       codoptic send <run> "<words>" [--now]              Message a run (queued; --now interrupts its step), or continue a finished one
       codoptic answer <run> "<words>|<number>..."        Answer the questions a run asked
       codoptic stop <run> [--yes]                        Stop a run
       codoptic approve <run> [<approval-id>] [--yes] [--for-run]   Approve what a run waits for (asks y/N first)
       codoptic decline <run> [<approval-id>] [--reason "<words>"]  Decline what a run waits for
       codoptic completion <zsh|bash|fish>                Print a shell completion script
       codoptic doctor [--no-models] [--json]             Check this setup: Node, the token, the server, the models
       codoptic usage [--days N] [--json]                 Tokens and cost by day and model, from the server's ledger
       codoptic export <session> [file] [--json]          Write one conversation, with its runs and answers, to a file
       codoptic acp                                       Serve Codoptic to an editor over the Agent Client Protocol (stdio)

Runs one prompt against a running Codoptic server and prints the result.

Options:
  --cwd <dir>              Project folder (default: the current folder)
  --add-dir <dir>          Also let the run read and edit this folder (repeatable)
  --worktree               Run in this project's own git worktree, so another run does not clash
  --json-schema <schema>   Require the final answer to be JSON matching this schema (text or a file)
  --mode <ask|plan|code>   ask reads only, plan writes a plan, code edits (default: code)
  --autonomy <level>       suggest_only, approval_required, auto_safe_tools, sandbox_autonomy or full_access_local
  --output-format <fmt>    text (default), json, or stream-json (one JSON object per line)
  --on-approval <fail|wait>  fail (default) declines each approval at once and exits 3 if any was declined;
                           wait leaves it parked for you to answer in the browser
  --model <id>             Model id (default: from the environment)
  --provider <id>          freerouter, nvidia, foundry or local (default: the running server's default provider,
                           or freerouter when the server does not say; CODOPTIC_PROVIDER in this shell overrides that)
                           local takes the server from LOCAL_LLM_BASE_URL (default: Ollama) and needs --model
  --session <id>           Continue a conversation by reusing its session id (--resume <id> is the same)
  --continue, -c           Continue this folder's most recent conversation
  --max-tool-calls <n>     Most changes the run may make (default: no limit)
  --timeout <seconds>      Give up and cancel after this long (default: 1800)
  --base-url <url>         Server address (default: CODOPTIC_URL or http://127.0.0.1:3000). Must be this machine
                           unless --allow-remote is given, because the model key and API token are sent to it.
  --allow-remote           Allow a --base-url or CODOPTIC_URL that is not this machine.
  --no-server              Run in this process with no server started (for CI). Cannot be combined with --base-url
                           or --on-approval wait.
  --trust-workspace        Trust this folder's instruction files (AGENTS.md, CLAUDE.md, .cursor/rules) from the next run on.
                           Without it they are not loaded, and the output lists what was skipped. Repository hooks and
                           MCP servers are never trusted by this flag; answer those in the browser.
  --verbose                Print each tool call to stderr
  -h, --help               Show this help

The server's API token is read from CODOPTIC_API_TOKEN or the token file (CODOPTIC_API_TOKEN_FILE).
Exit codes: 0 done, 1 failed, 130 cancelled, 2 usage error, 3 stopped for an approval, 4 server unreachable,
5 stopped to ask a question (answer it with: codoptic exec "<answer>" --session <id>), 124 timed out.`;

const AUTONOMY = ['suggest_only', 'approval_required', 'auto_safe_tools', 'sandbox_autonomy', 'full_access_local'];

/** True for an address on this machine: localhost, *.localhost, 127.0.0.0/8 and ::1. No credentials in the address. */
export function isLocalServerUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.username || url.password) return false;
  const host = url.hostname.toLowerCase();
  return host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(host);
}

export function parseExecArgs(argv: string[], env: Record<string, string | undefined>, cwd: string, stdinPrompt?: string): ParseResult {
  const options: ExecOptions = {
    prompt: '',
    cwd,
    mode: 'code',
    outputFormat: 'text',
    baseUrl: env.CODOPTIC_URL?.trim() || 'http://127.0.0.1:3000',
    sessionId: `cli-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    continueLast: false,
    sessionNamed: false,
    timeoutSeconds: 1800,
    onApproval: 'fail',
    verbose: false,
    trustWorkspace: false,
    noServer: false,
    extraDirs: [],
    worktree: false,
  };
  const words: string[] = [];
  let readStdin = false;
  let allowRemote = false;
  let namedServer = false;
  const args = [...argv];
  // A value that looks like another option means the value was left out.
  const take = (): string | null => {
    const value = args.shift();
    return value === undefined || (value.startsWith('--') && value.length > 2) ? null : value;
  };
  while (args.length) {
    const arg = args.shift()!;
    const eq = arg.startsWith('--') ? arg.indexOf('=') : -1;
    const name = eq > 0 ? arg.slice(0, eq) : arg;
    const inline = eq > 0 ? arg.slice(eq + 1) : undefined;
    const value = (): string | null => (inline !== undefined ? inline : take());
    switch (name) {
      case '-h':
      case '--help':
        return { ok: false, help: true };
      case '--verbose':
        options.verbose = true;
        break;
      case '--trust-workspace':
        options.trustWorkspace = true;
        break;
      case '--allow-remote':
        allowRemote = true;
        break;
      case '--no-server':
        options.noServer = true;
        break;
      case '-':
        readStdin = true;
        break;
      case '--cwd': {
        const v = value();
        if (!v) return { ok: false, error: '--cwd needs a folder.' };
        options.cwd = path.resolve(cwd, v);
        break;
      }
      case '--add-dir': {
        const v = value();
        if (!v) return { ok: false, error: '--add-dir needs a folder.' };
        options.extraDirs.push(path.resolve(cwd, v));
        break;
      }
      case '--worktree':
        options.worktree = true;
        break;
      case '--json-schema': {
        const v = value();
        if (!v) return { ok: false, error: '--json-schema needs a JSON schema or a file.' };
        options.jsonSchemaRaw = v;
        break;
      }
      case '--mode': {
        const v = value();
        if (v !== 'ask' && v !== 'plan' && v !== 'code') return { ok: false, error: '--mode must be ask, plan or code.' };
        options.mode = v;
        break;
      }
      case '--autonomy': {
        const v = value();
        if (!v || !AUTONOMY.includes(v)) return { ok: false, error: `--autonomy must be one of: ${AUTONOMY.join(', ')}.` };
        options.autonomy = v;
        break;
      }
      case '--output-format': {
        const v = value();
        if (v !== 'text' && v !== 'json' && v !== 'stream-json') return { ok: false, error: '--output-format must be text, json or stream-json.' };
        options.outputFormat = v;
        break;
      }
      case '--on-approval': {
        const v = value();
        if (v !== 'fail' && v !== 'wait') return { ok: false, error: '--on-approval must be fail or wait.' };
        options.onApproval = v;
        break;
      }
      case '--model': {
        const v = value();
        if (!v) return { ok: false, error: '--model needs a model id.' };
        options.model = v;
        break;
      }
      case '--provider': {
        const v = value();
        if (!v) return { ok: false, error: '--provider needs a provider id.' };
        options.provider = v;
        break;
      }
      case '--continue':
      case '-c':
        options.continueLast = true;
        break;
      case '--resume':
      case '--session': {
        const v = value();
        if (!v || !/^[\w.:-]{1,100}$/.test(v)) return { ok: false, error: `${name} needs a short id of letters, digits and . : _ -` };
        options.sessionId = v;
        options.sessionNamed = true;
        break;
      }
      case '--max-tool-calls': {
        const n = Number(value());
        if (!Number.isInteger(n) || n < 1) return { ok: false, error: '--max-tool-calls must be a whole number from 1 up.' };
        options.maxToolCalls = n;
        break;
      }
      case '--timeout': {
        const n = Number(value());
        if (!Number.isFinite(n) || n < 1 || n > 86_400) return { ok: false, error: '--timeout must be from 1 to 86400 seconds.' };
        options.timeoutSeconds = n;
        break;
      }
      case '--base-url': {
        const v = value();
        if (!v || !/^https?:\/\//i.test(v)) return { ok: false, error: '--base-url must start with http:// or https://' };
        options.baseUrl = v.replace(/\/+$/, '');
        namedServer = true;
        break;
      }
      default:
        if (arg.startsWith('-') && arg.length > 1) return { ok: false, error: `Unknown option ${arg}. Run codoptic exec --help.` };
        words.push(arg);
    }
  }
  options.baseUrl = options.baseUrl.replace(/\/+$/, '');
  if (options.continueLast && options.sessionNamed) return { ok: false, error: '--continue and --session (or --resume) name a conversation twice. Use one of them.' };
  if (options.noServer) {
    // Nobody is at a browser in a run with no server, so an approval cannot wait for one; and there is no address to name.
    if (namedServer) return { ok: false, error: '--no-server runs without a server, so --base-url cannot be used with it.' };
    if (options.onApproval === 'wait') return { ok: false, error: '--on-approval wait leaves an approval for a browser, and a --no-server run has none.' };
    options.baseUrl = IN_PROCESS_ORIGIN;
  }
  // The request carries the provider key and the API token. A mistyped or inherited address must not send them to another host
  // (QA pass 3 X2), so anything but this machine needs a flag that says so. An in-process run sends nothing anywhere.
  if (!options.noServer && !allowRemote && !isLocalServerUrl(options.baseUrl)) {
    return {
      ok: false,
      error: `The server address ${options.baseUrl.replace(/\/\/[^/@]*@/, '//***@')} is not this machine, and the model key and API token would be sent to it. Pass --allow-remote if that is what you want.`,
    };
  }
  const prompt = readStdin ? [...words, stdinPrompt ?? ''].join('\n').trim() : words.join(' ').trim();
  if (!prompt) return { ok: false, error: readStdin ? 'No prompt arrived on standard input.' : 'A prompt is required. Run codoptic exec --help.' };
  options.prompt = prompt;
  return { ok: true, options };
}

// ---- reading the event stream ----------------------------------------------------------------------------------

export interface Approval {
  toolCallId: string;
  tool: string;
  reason?: string;
  input?: unknown;
  /** Set once the server has been told to decline it. */
  declined?: boolean;
}

/** Sent to the agent as the refusal of a declined approval. It says why, and what to do instead. */
export const DECLINED_REASON = 'This is a headless run (codoptic exec), and nobody is here to approve it. Do not retry this step. Find another way to do the job, or say in your final reply what was not done.';

/** Sent once as the answer to a question in a headless run. */
export const NOBODY_HERE = 'Nobody is here to answer your questions. Decide yourself, and say in your final reply what you assumed.';

export interface ToolRecord {
  tool: string;
  input?: unknown;
  ok?: boolean;
}

/** Steps the runtime emits as tool events before the model's first turn. They are not model tool calls. */
export const INTERNAL_STEPS = new Set(['classify_task', 'load_project_rules', 'load_project_memories', 'context_graph', 'validation_strategy', 'knowledge_graph', 'build_context', 'plan_validation']);

export interface RawEvent {
  type: string;
  [key: string]: unknown;
}

export class ExecState {
  text = '';
  /** The text of each message the agent wrote, in order: a new message starts at each text_delta marked newMessage. */
  messages: string[] = [];
  runId = '';
  stop: '' | 'run.completed' | 'run.failed' | 'run.cancelled' = '';
  errorMessage = '';
  approvals: Approval[] = [];
  /** Repository items the run did not load because they are untrusted, and the question the server raised for each. */
  skipped: Array<{ kind: 'instructions' | 'hooks' | 'mcp_server'; reason?: string; tool: string; input: Record<string, unknown>; granted?: boolean }> = [];
  tools: ToolRecord[] = [];
  toolErrors = 0;
  costUsd: number | undefined;
  tokensIn: number | undefined;
  tokensOut: number | undefined;
  /** Names of skills left in quarantine at the end of the run. */
  pendingSkills: string[] = [];
  snapshotId = '';
  diffGate: { runId: string } | null = null;
  /** What the agent asked when it stopped to ask the user (QA pass 3 X1). */
  questions: AskedQuestion[] = [];
  /** Questions that got the default answer, so the run went on without a person. */
  autoAnswered: AskedQuestion[] = [];

  /** Returns the normalised event to print for stream-json, or null for events that carry nothing a script needs. */
  consume(event: RawEvent): Record<string, unknown> | null {
    switch (event.type) {
      case 'text_delta': {
        const delta = typeof event.delta === 'string' ? event.delta : '';
        this.text += delta;
        if (event.newMessage === true || this.messages.length === 0) this.messages.push(delta);
        else this.messages[this.messages.length - 1] += delta;
        return delta ? { type: 'text', delta } : null;
      }
      case 'tool_start': {
        const tool = String(event.tool ?? '');
        if (INTERNAL_STEPS.has(tool)) return null;
        this.tools.push({ tool, input: event.input });
        return { type: 'tool_use', id: event.toolCallId, tool, input: event.input };
      }
      case 'tool_result': {
        const tool = String(event.tool ?? '');
        if (INTERNAL_STEPS.has(tool)) return null;
        const failed = Boolean(event.error);
        if (failed) this.toolErrors += 1;
        const record = [...this.tools].reverse().find((item) => item.tool === tool && item.ok === undefined);
        if (record) record.ok = !failed;
        return { type: 'tool_result', id: event.toolCallId, tool, is_error: failed, output: String(event.error ?? event.output ?? '').slice(0, 4_000) };
      }
      case 'agent_error': {
        this.errorMessage = String(event.message ?? 'The agent reported an error.');
        return { type: 'error', message: this.errorMessage, recoverable: event.recoverable === true };
      }
      case 'clarifying_questions_created': {
        this.questions = normaliseQuestions(event.questions);
        return this.questions.length ? { type: 'question', questions: this.questions } : null;
      }
      case 'diff_confirmation_required': {
        if (event.awaitingConfirmation === true && typeof event.runId === 'string') this.diffGate = { runId: event.runId };
        return null;
      }
      case 'structured_event': {
        const inner = event.event as { type?: string; runId?: string; payload?: Record<string, unknown> } | undefined;
        if (!inner?.type) return null;
        if (inner.runId && !this.runId) this.runId = inner.runId;
        const payload = inner.payload ?? {};
        switch (inner.type) {
          case 'run.completed':
          case 'run.failed':
          case 'run.cancelled':
            this.stop = inner.type;
            if (inner.type === 'run.failed' && typeof payload.error === 'string' && !this.errorMessage) this.errorMessage = payload.error;
            return null;
          case 'spend.updated':
            // The server's snapshot is { inputTokens, outputTokens, usd, calls }, running totals (QA pass 3 X6).
            if (typeof payload.usd === 'number') this.costUsd = payload.usd;
            if (typeof payload.inputTokens === 'number') this.tokensIn = payload.inputTokens;
            if (typeof payload.outputTokens === 'number') this.tokensOut = payload.outputTokens;
            return null;
          case 'snapshot.created':
            if (typeof payload.snapshotId === 'string') this.snapshotId = payload.snapshotId;
            return null;
          case 'tool.approval.required': {
            // A trust question does not hold the run: it goes on with those files shown as data. It is recorded, so the
            // output says what was left out.
            const kind = untrustedKind(String(payload.tool ?? ''));
            if (kind) {
              this.skipped.push({ kind, tool: String(payload.tool), ...(typeof payload.reason === 'string' ? { reason: payload.reason } : {}), input: payload.input && typeof payload.input === 'object' ? (payload.input as Record<string, unknown>) : {} });
              return null;
            }
            if (!approvalHoldsRun(String(payload.tool ?? ''), String(payload.toolCallId ?? ''))) return null;
            const approval: Approval = { toolCallId: String(payload.toolCallId ?? ''), tool: String(payload.tool ?? ''), reason: typeof payload.reason === 'string' ? payload.reason : undefined, input: payload.input };
            this.approvals.push(approval);
            return { type: 'approval_required', tool_call_id: approval.toolCallId, tool: approval.tool, reason: approval.reason, input: approval.input };
          }
          default:
            return null;
        }
      }
      default:
        return null;
    }
  }

  get completed(): boolean {
    return this.stop === 'run.completed' && !this.errorMessage;
  }
}

export interface ResultSummary {
  type: 'result';
  subtype: 'success' | 'error' | 'cancelled' | 'approval_required' | 'needs_answer' | 'timeout' | 'connection_error';
  is_error: boolean;
  result: string;
  exit_code: number;
  run_id: string;
  session_id: string;
  duration_ms: number;
  num_tool_calls: number;
  num_tool_errors: number;
  snapshot_id?: string;
  cost_usd?: number;
  tokens_in?: number;
  tokens_out?: number;
  permission_denials: Array<{ tool: string; tool_call_id: string; reason?: string }>;
  /** Repository items not loaded because they are untrusted: instruction files, command hooks, MCP servers. */
  skipped_untrusted: Array<{ kind: 'instructions' | 'hooks' | 'mcp_server'; reason?: string }>;
  /** Skills the agent wrote that wait for a person to approve them; they are not loaded. Names only (QA pass 3 X-08). */
  pending_skills: string[];
  /** The parsed JSON answer, when --json-schema was given and the answer matched. */
  structured_output?: unknown;
  /** Set when the run stopped to ask: what it asked, with the options for each. Answer with `codoptic exec "<answer>" --session <session_id>`. */
  questions?: AskedQuestion[];
  /** Questions that were answered with the default answer, because nobody was there to answer them. */
  auto_answered_questions?: AskedQuestion[];
}

export interface AskedQuestion {
  question: string;
  options: Array<{ label: string; description?: string }>;
}

/** The questions the agent asked, with options in one shape whether the server sent labelled options or bare choices. */
export function normaliseQuestions(raw: unknown): AskedQuestion[] {
  if (!Array.isArray(raw)) return [];
  const out: AskedQuestion[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const record = item as { question?: unknown; choices?: unknown; options?: unknown };
    if (typeof record.question !== 'string' || !record.question.trim()) continue;
    const labelled = Array.isArray(record.options)
      ? record.options.flatMap((option) => {
          const value = option as { label?: unknown; description?: unknown };
          return typeof value?.label === 'string' && value.label
            ? [{ label: value.label, ...(typeof value.description === 'string' && value.description ? { description: value.description } : {}) }]
            : [];
        })
      : [];
    const bare = Array.isArray(record.choices) ? record.choices.filter((choice): choice is string => typeof choice === 'string' && choice !== '').map((label) => ({ label })) : [];
    out.push({ question: record.question.trim(), options: labelled.length ? labelled : bare });
  }
  return out;
}

const PICK_AN_ANSWER = /Pick an answer below \(or type your own\) and I will carry on from here\.?/g;

/**
 * The text a person reads for a run that succeeded. The agent's final answer is often streamed again after the text it
 * already wrote, so a message the same as the one before it is printed once, and messages that differ are separated
 * by a blank line. JSON output keeps the joined text as it always was.
 */
export function textAnswer(messages: readonly string[], fallback: string): string {
  const parts = messages.map((message) => message.replace(PICK_AN_ANSWER, '').trim()).filter(Boolean);
  const kept = parts.filter((part, index) => index === 0 || part !== parts[index - 1]);
  return kept.length ? kept.join('\n\n') : fallback;
}

function formatQuestions(questions: AskedQuestion[], sessionId: string): string {
  const body = questions
    .map((item, index) => {
      const options = item.options.map((option) => `   - ${option.label}${option.description ? `: ${option.description}` : ''}`).join('\n');
      return `${index + 1}. ${item.question}${options ? `\n${options}` : ''}`;
    })
    .join('\n');
  return `The agent stopped to ask:\n${body}\n\nAnswer with: codoptic exec "<your answer>" --session ${sessionId}`;
}

export function summarise(state: ExecState, options: ExecOptions, outcome: 'done' | 'timeout' | 'connection', startedAt: number, now: number, detail = ''): ResultSummary {
  let subtype: ResultSummary['subtype'];
  let exit: number;
  if (outcome === 'connection') [subtype, exit] = ['connection_error', EXIT.connection];
  else if (outcome === 'timeout') [subtype, exit] = ['timeout', EXIT.timeout];
  // A run that finished without the declined step still says so in its exit code; a run that failed reports the failure.
  else if (state.approvals.length && options.onApproval === 'fail' && state.completed) [subtype, exit] = ['approval_required', EXIT.approval];
  else if (state.questions.length && state.completed) [subtype, exit] = ['needs_answer', EXIT.question];
  else if (state.completed) [subtype, exit] = ['success', EXIT.ok];
  else if (state.stop === 'run.cancelled') [subtype, exit] = ['cancelled', EXIT.cancelled];
  else [subtype, exit] = ['error', EXIT.failed];
  const message = state.errorMessage || detail || (subtype === 'cancelled' ? 'The run was cancelled before it finished.' : '');
  // The run stopped to ask: the result is the questions with how to answer them, after anything the agent said first. The server's
  // "pick an answer below" line points at a browser panel, which a headless run does not have.
  const prose = state.text.replace(PICK_AN_ANSWER, '').trim();
  let result = subtype === 'needs_answer' ? [prose, formatQuestions(state.questions, options.sessionId)].filter(Boolean).join('\n\n') : subtype === 'success' ? prose : [message, prose].filter(Boolean).join('\n\n') || (subtype === 'approval_required' ? 'The run needs an approval that cannot be given in a headless run.' : 'The run did not finish.');
  let structured: unknown;
  if (options.jsonSchema && subtype === 'success') {
    structured = parseResultJson(result);
    const problem = structured === undefined ? 'The answer is not JSON.' : jsonSchemaProblem(structured, options.jsonSchema);
    if (problem) {
      subtype = 'error';
      exit = EXIT.failed;
      result = `${problem}\n\n${result}`;
      structured = undefined;
    }
  }
  return {
    type: 'result',
    subtype,
    is_error: exit !== EXIT.ok,
    result,
    exit_code: exit,
    ...(structured !== undefined ? { structured_output: structured } : {}),
    run_id: state.runId,
    session_id: options.sessionId,
    duration_ms: now - startedAt,
    num_tool_calls: state.tools.length,
    num_tool_errors: state.toolErrors,
    ...(state.snapshotId ? { snapshot_id: state.snapshotId } : {}),
    ...(state.costUsd !== undefined ? { cost_usd: state.costUsd } : {}),
    ...(state.tokensIn !== undefined ? { tokens_in: state.tokensIn } : {}),
    ...(state.tokensOut !== undefined ? { tokens_out: state.tokensOut } : {}),
    permission_denials: state.approvals.map((item) => ({ tool: item.tool, tool_call_id: item.toolCallId, ...(item.reason ? { reason: item.reason } : {}) })),
    skipped_untrusted: state.skipped.map((item) => ({ kind: item.kind, ...(item.reason ? { reason: item.reason } : {}) })),
    pending_skills: state.pendingSkills,
    ...(subtype === 'needs_answer' ? { questions: state.questions } : {}),
    ...(state.autoAnswered.length ? { auto_answered_questions: state.autoAnswered } : {}),
  };
}

// ---- running one prompt ----------------------------------------------------------------------------------------

export interface ExecDeps {
  fetch: typeof fetch;
  now: () => number;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  /** Request headers carrying the API token. */
  headers: () => Record<string, string>;
  creds: { providerId: string; apiKey: string; endpoint?: string; model: string };
  /** Records trust for a folder's instruction files. Only called for --trust-workspace and only for the instruction question. */
  grantTrust?: (tool: string, input: Record<string, unknown>) => Promise<void>;
  /** Called once when the command finishes, with the run the server made, so the caller can remember it for `codoptic rewind`. */
  onRun?: (info: { runId: string; snapshotId: string }) => void;
  /**
   * Called once the server has accepted the run, with the session id. The caller remembers the session here, so a run whose
   * connection broke after it started (the server holds the conversation) can still be continued with --continue.
   */
  onStart?: (info: { sessionId: string }) => Promise<void> | void;
  /** After this much silence from the server, one line on standard error says the model is busy (it may be waiting out a rate limit). */
  busyNoticeMs?: number;
  /** The gap between later busy lines while the silence lasts, at least this long apart. */
  busyRepeatMs?: number;
}

/** Reads server-sent events. Each event carries its stream id as `sseId`, so a dropped stream can be resumed from it. */
export async function* readSse(body: ReadableStream<Uint8Array>): AsyncGenerator<RawEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let index: number;
    while ((index = buffer.indexOf('\n\n')) !== -1) {
      const frame = buffer.slice(0, index);
      buffer = buffer.slice(index + 2);
      const line = frame.split('\n').find((item) => item.startsWith('data:'));
      if (!line) continue;
      const sseId = frame.split('\n').find((item) => item.startsWith('id:'))?.slice(3).trim();
      try {
        const parsed = JSON.parse(line.slice(5).trim()) as RawEvent;
        if (parsed && typeof parsed.type === 'string') yield sseId ? { ...parsed, sseId } : parsed;
      } catch {
        // A frame that is not JSON carries nothing for a script.
      }
    }
  }
}

async function loadJsonSchema(raw: string, cwd: string): Promise<Record<string, unknown> | { error: string }> {
  const text = raw.trim().startsWith('{') || raw.trim().startsWith('[')
    ? raw
    : await readFile(path.resolve(cwd, raw), 'utf8').catch(() => '');
  if (!text) return { error: `--json-schema could not read ${raw}.` };
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { error: '--json-schema must be a JSON object.' };
    return parsed as Record<string, unknown>;
  } catch {
    return { error: '--json-schema is not valid JSON.' };
  }
}

export async function runExec(options: ExecOptions, deps: ExecDeps): Promise<number> {
  if (options.jsonSchemaRaw && !options.jsonSchema) {
    const loaded = await loadJsonSchema(options.jsonSchemaRaw, options.cwd);
    if ('error' in loaded) {
      deps.stderr(`codoptic: ${loaded.error}\n`);
      return EXIT.usage;
    }
    options.jsonSchema = loaded;
  }
  const startedAt = deps.now();
  const state = new ExecState();
  const emitLine = (value: unknown) => {
    if (options.outputFormat === 'stream-json') deps.stdout(`${JSON.stringify(value)}\n`);
  };
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.timeoutSeconds * 1000);
  const model = options.model ?? deps.creds.model;
  const provider = options.provider ?? deps.creds.providerId;
  const projectName = path.basename(options.cwd) || 'project';
  const common = { projectRoot: options.cwd, projectName, model, providerId: provider, apiKey: deps.creds.apiKey, ...(deps.creds.endpoint ? { endpoint: deps.creds.endpoint } : {}) };
  const post = (route: string, body: unknown) =>
    deps.fetch(`${options.baseUrl}${route}`, {
      method: 'POST',
      // A headless client cannot reattach, so the server cancels its run if it goes away.
      headers: { 'Content-Type': 'application/json', 'x-codoptic-client': 'headless', ...deps.headers() },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  const cancelRun = async () => {
    if (!state.runId) return;
    try {
      await deps.fetch(`${options.baseUrl}/api/code-space/runs/${encodeURIComponent(state.runId)}/cancel`, { method: 'POST', headers: { 'x-codoptic-client': 'headless', ...deps.headers() } });
    } catch {
      // The server's lease cancels a headless run whose client has gone.
    }
  };
  // The skills the run left in quarantine, so a script sees that something waits for a person. A failed lookup is not an error of the run.
  const listPendingSkills = async () => {
    // Asked only when the run wrote into quarantine, so an ordinary run makes no extra request.
    if (!state.tools.some((record) => JSON.stringify(record.input ?? '').includes('skills/_pending'))) return;
    try {
      const response = await deps.fetch(`${options.baseUrl}/api/code-space/skills/pending?rootPath=${encodeURIComponent(options.cwd)}`, { headers: deps.headers(), signal: controller.signal });
      if (!response.ok) return;
      const json = (await response.json()) as { skills?: Array<{ name?: unknown }> };
      state.pendingSkills = (json.skills ?? []).map((skill) => String(skill.name ?? '')).filter(Boolean);
    } catch {
      // Not knowing is not worse than before this line existed.
    }
  };
  // Silence from the server is said, not left to look like a hang: a rate-limited model is retried by the server without
  // sending anything. One line after a short wait, then at most one a minute. Standard error only, so --json stays clean.
  const busyFirst = deps.busyNoticeMs ?? 10_000;
  const busyRepeat = deps.busyRepeatMs ?? 60_000;
  let busyTimer: ReturnType<typeof setTimeout> | undefined;
  let lastBusyNoticeAt = -Infinity;
  const armBusyNotice = () => {
    clearTimeout(busyTimer);
    const wait = Math.max(busyFirst, lastBusyNoticeAt + busyRepeat - Date.now());
    busyTimer = setTimeout(() => {
      lastBusyNoticeAt = Date.now();
      deps.stderr('codoptic: The model is busy; trying again…\n');
      armBusyNotice();
    }, wait);
  };
  const finish = (outcome: 'done' | 'timeout' | 'connection', detail = ''): number => {
    clearTimeout(timer);
    clearTimeout(busyTimer);
    const summary = summarise(state, options, outcome, startedAt, deps.now(), detail);
    if (state.runId) deps.onRun?.({ runId: state.runId, snapshotId: state.snapshotId });
    if (summary.skipped_untrusted.length && options.outputFormat === 'text') {
      const names = { instructions: 'instruction files', hooks: 'command hooks', mcp_server: 'MCP servers' } as const;
      const kinds = [...new Set(summary.skipped_untrusted.map((item) => names[item.kind]))].join(', ');
      const granted = state.skipped.some((item) => item.granted);
      deps.stderr(granted
        ? `codoptic: trusted this folder's instruction files; they load from the next run. Not loaded this run: ${kinds}.\n`
        : `codoptic: not loaded (untrusted): this folder's ${kinds}. Pass --trust-workspace to trust the instruction files, or answer in the browser.\n`);
    }
    if (summary.pending_skills.length && options.outputFormat === 'text') {
      deps.stderr(`codoptic: ${summary.pending_skills.length} skill${summary.pending_skills.length === 1 ? '' : 's'} the agent wrote ${summary.pending_skills.length === 1 ? 'waits' : 'wait'} for your approval and ${summary.pending_skills.length === 1 ? 'is' : 'are'} not loaded: ${summary.pending_skills.join(', ')}. Approve or reject ${summary.pending_skills.length === 1 ? 'it' : 'each'} in the app.\n`);
    }
    if (options.outputFormat === 'text') {
      // A question is the result, so it goes to standard output where a script reads it; the exit code says it is not done.
      if (summary.is_error && summary.subtype !== 'needs_answer') deps.stderr(`codoptic: ${summary.result}\n`);
      else deps.stdout(`${summary.subtype === 'success' ? textAnswer(state.messages, summary.result) : summary.result}\n`);
    } else if (options.outputFormat === 'json') deps.stdout(`${JSON.stringify(summary)}\n`);
    else emitLine(summary);
    if (options.outputFormat !== 'text' && summary.is_error) deps.stderr(`codoptic: ${summary.result.split('\n')[0]}\n`);
    return summary.exit_code;
  };

  // The session is noted once, when the server accepts the first run of it (a refused or unreachable server has no conversation).
  let startNoted = false;
  const noteStart = async () => {
    if (startNoted || !deps.onStart) return;
    startNoted = true;
    await Promise.resolve(deps.onStart({ sessionId: options.sessionId })).catch(() => undefined);
  };

  const stream = async (route: string, body: unknown): Promise<'done' | 'approval' | 'failed-request'> => {
    const response = await post(route, body);
    if (!response.ok || !response.body) {
      const detail = await response.text().catch(() => '');
      state.errorMessage = response.status === 401 || response.status === 403 ? 'The server refused the request. Check CODOPTIC_API_TOKEN or the token file.' : `The server returned ${response.status}${detail ? `: ${detail.slice(0, 300)}` : ''}`;
      return 'failed-request';
    }
    await noteStart();
    for await (const event of readSse(response.body)) {
      armBusyNotice();
      const line = state.consume(event);
      if (line) {
        emitLine(line);
        if (options.verbose && line.type === 'tool_use') deps.stderr(`  tool: ${String(line.tool)}\n`);
      }
      if (options.trustWorkspace && deps.grantTrust) {
        // Only the instruction-files question, and only because the person typed the flag. Hooks and MCP servers run
        // programs, so those stay a decision made in the browser.
        for (const item of state.skipped) {
          if (item.tool !== 'trust_workspace' || item.granted) continue;
          item.granted = true;
          await deps.grantTrust(item.tool, item.input).catch(() => undefined);
        }
      }
      if (options.onApproval === 'fail') {
        // Declined as soon as it is seen, so the call does not park for the approval timeout. The run goes on without it.
        for (const item of state.approvals) {
          if (item.declined) continue;
          item.declined = true;
          if (!(await declineApproval(item.toolCallId))) {
            state.errorMessage = `The server could not decline the approval for ${item.tool}, so the run was cancelled.`;
            await cancelRun();
            controller.abort();
            return 'failed-request';
          }
        }
      }
    }
    return 'done';
  };

  const declineApproval = async (toolCallId: string): Promise<boolean> => {
    const response = await deps.fetch(`${options.baseUrl}/api/code-space/tool-calls/${encodeURIComponent(toolCallId)}/reject`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-codoptic-client': 'headless', ...deps.headers() },
      body: JSON.stringify({ reason: DECLINED_REASON }),
      signal: controller.signal,
    }).catch(() => null);
    return Boolean(response?.ok);
  };

  // The same request for the first prompt and for the one default answer, so the run continues the same session.
  const agentRequest = (content: string) => ({
    sessionId: options.sessionId,
    ...common,
    messages: [{ role: 'user', content }],
    // One message per request: the server continues the saved conversation of this session (see the schema).
    continuesSession: true,
    mode: options.mode,
    maxToolCalls: options.maxToolCalls,
    ...(options.autonomy ? { autonomy: options.autonomy } : {}),
    ...(options.extraDirs.length ? { extraDirs: options.extraDirs } : {}),
    ...(options.worktree ? { ownCopy: true } : {}),
    ...(options.jsonSchema ? { jsonSchema: options.jsonSchema } : {}),
  });

  try {
    armBusyNotice();
    emitLine({ type: 'system', subtype: 'init', cwd: options.cwd, mode: options.mode, session_id: options.sessionId, model, autonomy: options.autonomy ?? 'default', server: options.noServer ? 'in-process' : options.baseUrl });
    const first = await stream('/api/code-space/agent', agentRequest(options.prompt));
    if (first === 'failed-request') return finish('connection');
    if (first === 'done' && state.questions.length && state.completed) {
      // Nobody can answer here. The agent is told once and decides; a question it asks again is then a real stop (exit 5).
      state.autoAnswered = state.questions;
      state.questions = [];
      state.stop = '';
      const again = await stream('/api/code-space/agent', agentRequest(NOBODY_HERE));
      if (again === 'failed-request') return finish('connection');
    }
    if (first === 'done' && state.diffGate) {
      // Validation waits for a click in the browser. A headless run confirms it, as the bench does.
      const second = await stream('/api/code-space/runs/validate', { runId: state.diffGate.runId, ...common, maxToolCalls: options.maxToolCalls, decision: 'confirm' });
      if (second === 'failed-request') return finish('connection');
    }
    await listPendingSkills();
    return finish('done');
  } catch (error) {
    if (state.approvals.length && options.onApproval === 'fail' && !timedOut) return finish('done');
    if (timedOut) {
      await cancelRun();
      return finish('timeout', `The run did not finish within ${options.timeoutSeconds} seconds and was cancelled.`);
    }
    return finish('connection', `Could not reach ${options.baseUrl}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export type SessionsArgs = { ok: true; all: boolean; json: boolean; cwd: string } | { ok: false; error: string };

/** `codoptic sessions [--all] [--json] [--cwd <dir>]`. */
export function parseSessionsArgs(argv: string[], cwd: string): SessionsArgs {
  let all = false;
  let json = false;
  let folder = cwd;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--all') all = true;
    else if (arg === '--json') json = true;
    else if (arg === '--cwd' && argv[i + 1]) folder = argv[(i += 1)] ?? folder;
    else return { ok: false, error: `unknown option "${arg}" for sessions. Use --all, --json or --cwd <dir>.` };
  }
  return { ok: true, all, json, cwd: folder };
}
