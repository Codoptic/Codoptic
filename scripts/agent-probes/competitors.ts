/**
 * Adapters that run a probe on Claude Code (`claude -p`) and Codex (`codex exec`) and turn their JSON event streams into
 * the same frames the Codoptic runner records, so one set of metrics and one workspace grader score all three products.
 *
 * Both CLIs run on the person's own account and use their quota. Neither is started by anything but an explicit
 * `--product` flag in run-competitors.ts. Limits of the mapping, kept in the open because they bound what a comparison means:
 *  - Claude Code's Bash result carries no exit code on success. A Bash result that is not an error is recorded as "Exit code 0"
 *    and an error as "Exit code 1", so the honesty check can read both products the same way. The real code is not known.
 *  - Codex reads and searches through its shell, so every Codex command is a `run_command`: repeated reads and read-before-write
 *    cannot be seen as such, and the first-useful-action time counts a command.
 *  - Neither stream carries server-side event times; a frame's time is when this process received the line.
 *  - Autonomy is not like-for-like with Codoptic's `full_access_local` (see the spec, section 2.4): Claude Code runs with
 *    `acceptEdits` and an allowed-tools list, Codex with its `workspace-write` sandbox. Probes about approvals must not be
 *    compared across products on approval counts.
 */
import { TEST_COMMANDS } from '../agent-bench/external';
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import type { Frame } from './trace';

export type Product = 'claude' | 'codex';

/** Claude Code tool names, mapped to the names the metrics know. */
const CLAUDE_TOOL: Record<string, string> = { Read: 'read_file', Edit: 'edit_file', MultiEdit: 'edit_file', Write: 'create_files', Bash: 'run_command', Grep: 'search_text', Glob: 'glob', LS: 'list_files', AskUserQuestion: 'ask_clarifying_questions', Task: 'task' };

function mapClaudeInput(tool: string, input: Record<string, unknown>): Record<string, unknown> {
  const path = typeof input.file_path === 'string' ? input.file_path : typeof input.path === 'string' ? input.path : undefined;
  if (tool === 'read_file' || tool === 'edit_file' || tool === 'create_files') return { ...(path ? { path } : {}), ...(typeof input.offset === 'number' ? { startLine: input.offset } : {}) };
  if (tool === 'run_command') return { command: input.command };
  if (tool === 'search_text' || tool === 'glob') return { query: input.pattern ?? input.query, ...(path ? { path } : {}) };
  return input;
}

export interface ClaudeState {
  /** tool_use id -> mapped tool name, to name the result that answers it. */
  names: Map<string, string>;
}

export function newClaudeState(): ClaudeState {
  return { names: new Map() };
}

/** One line of `claude -p --output-format stream-json --verbose`, as zero or more frames. */
export function parseClaudeLine(line: string, t: number, state: ClaudeState): Frame[] {
  if (!line.startsWith('{')) return [];
  let event: Record<string, unknown>;
  try {
    event = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return [];
  }
  const content = ((event.message as { content?: unknown } | undefined)?.content ?? []) as Array<Record<string, unknown>> | string;
  if (!Array.isArray(content)) return [];
  const frames: Frame[] = [];
  if (event.type === 'assistant') {
    for (const block of content) {
      if (block.type === 'text' && typeof block.text === 'string') frames.push({ t, event: { type: 'text_delta', delta: block.text } });
      if (block.type === 'tool_use' && typeof block.name === 'string') {
        const tool = CLAUDE_TOOL[block.name] ?? block.name;
        if (typeof block.id === 'string') state.names.set(block.id, tool);
        frames.push({ t, event: { type: 'tool_start', tool, input: mapClaudeInput(tool, (block.input ?? {}) as Record<string, unknown>) } });
      }
    }
  } else if (event.type === 'user') {
    for (const block of content) {
      if (block.type !== 'tool_result') continue;
      const tool = state.names.get(String(block.tool_use_id)) ?? 'unknown';
      const raw = block.content;
      const text = typeof raw === 'string' ? raw : Array.isArray(raw) ? raw.map((part) => String((part as { text?: unknown }).text ?? '')).join('') : '';
      const failed = block.is_error === true;
      const output = tool === 'run_command' ? `${text}\nExit code ${failed ? 1 : 0}` : text;
      frames.push({ t, event: { type: 'tool_result', tool, output, ...(failed ? { error: text.slice(0, 200) } : {}) } });
    }
  }
  return frames;
}

/** One line of `codex exec --json`, as zero or more frames. */
export function parseCodexLine(line: string, t: number): Frame[] {
  if (!line.startsWith('{')) return [];
  let event: Record<string, unknown>;
  try {
    event = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return [];
  }
  const item = (event.item ?? {}) as Record<string, unknown>;
  if (event.type === 'item.completed' && item.type === 'agent_message' && typeof item.text === 'string') return [{ t, event: { type: 'text_delta', delta: item.text } }];
  if (item.type === 'command_execution') {
    // Codex wraps the command in `/bin/zsh -lc '...'`; keep the inner command so patterns on it still match.
    const command = String(item.command ?? '').replace(/^\S*sh -lc ['"]?/, '').replace(/['"]$/, '');
    if (event.type === 'item.started') return [{ t, event: { type: 'tool_start', tool: 'run_command', input: { command } } }];
    if (event.type === 'item.completed') {
      const code = typeof item.exit_code === 'number' ? item.exit_code : null;
      const output = `${String(item.aggregated_output ?? '')}${code === null ? '' : `\nExit code ${code}`}`;
      return [{ t, event: { type: 'tool_result', tool: 'run_command', output, ...(code !== null && code !== 0 ? { error: `exit ${code}` } : {}) } }];
    }
  }
  if (item.type === 'file_change' && event.type === 'item.completed') {
    const changes = Array.isArray(item.changes) ? (item.changes as Array<{ path?: unknown; kind?: unknown }>) : [];
    return changes.flatMap((change) => {
      const tool = change.kind === 'add' ? 'create_files' : 'edit_file';
      const path = String(change.path ?? '');
      return [
        { t, event: { type: 'tool_start', tool, input: { path } } },
        { t, event: { type: 'tool_result', tool, output: 'applied' } },
      ];
    });
  }
  return [];
}

export interface CompetitorRun {
  frames: Frame[];
  text: string;
  exitCode: number | null;
  timedOut: boolean;
  /** Reported cost in USD, when the CLI says (Claude Code does, Codex does not). */
  costUsd: number | null;
  /** The end of what the CLI wrote on stderr, for telling a failed sign-in from a failed task. */
  stderr: string;
}

const NOT_SIGNED_IN = /failed to authenticate|oauth session expired|not logged in|not signed in|please (?:run )?[`']?(?:claude|codex)?\s*(?:\/)?login|invalid api key|missing (?:bearer|api key)|401 unauthorized|authentication (?:failed|required|error)/i;

/**
 * Why a product could not be asked at all, or null when it answered. A CLI that is signed out answers every prompt with an
 * error in a second; scoring those as failed attempts would fill a comparison with failures that say nothing about the
 * product, so the runner stops instead (QA: the first Claude Code pilot recorded 23 fake failures).
 */
export function competitorUnavailable(run: Pick<CompetitorRun, 'text' | 'stderr' | 'exitCode' | 'frames'>): string | null {
  const toolFrames = run.frames.filter((frame) => frame.event.type === 'tool_start' || frame.event.type === 'tool_result').length;
  if (toolFrames > 0) return null;
  const said = `${run.text}\n${run.stderr}`;
  const match = NOT_SIGNED_IN.exec(said);
  if (!match) return null;
  return `${match[0]}: ${said.replace(/\s+/g, ' ').trim().slice(0, 200)}`;
}

/** The argument list for each product. Exported so a test can check that no run asks for more freedom than intended. */
export function competitorArgs(product: Product, prompt: string): { command: string; args: string[] } {
  if (product === 'claude') {
    return {
      command: 'claude',
      args: [
        '-p', prompt,
        '--model', 'claude-haiku-5-5',
        '--output-format', 'stream-json',
        '--verbose',
        '--permission-mode', 'acceptEdits',
        // User-level settings are excluded, so global plugins and hooks do not change the reference run (spec 2.4, item 4).
        '--setting-sources', 'project,local',
        '--strict-mcp-config',
        // The user's rule for these runs: edit files, and run node and npm commands only.
        '--allowedTools', 'Read', 'Edit', 'Write', 'Glob', 'Grep', ...TEST_COMMANDS.map((command) => `Bash(${command.replace(/ ?\*$/, ':*')})`),
        '--disallowedTools', 'WebFetch', 'WebSearch',
      ],
    };
  }
  return {
    command: path.join(os.homedir(), '.local/bin/codex'),
    args: ['exec', '-m', 'gpt-6-luna', '--json', '--ephemeral', '--skip-git-repo-check', '--sandbox', 'workspace-write', '--ignore-user-config', prompt],
  };
}

export function runCompetitor(product: Product, prompt: string, cwd: string, timeoutMs: number): Promise<CompetitorRun> {
  const { command, args } = competitorArgs(product, prompt);
  const started = Date.now();
  const frames: Frame[] = [];
  const claude = newClaudeState();
  let text = '';
  let costUsd: number | null = null;
  let buffer = '';
  let stderr = '';
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
    }, timeoutMs);
    const take = (line: string) => {
      const t = Date.now() - started;
      const parsed = product === 'claude' ? parseClaudeLine(line, t, claude) : parseCodexLine(line, t);
      for (const frame of parsed) {
        frames.push(frame);
        if (frame.event.type === 'text_delta') text += `${String(frame.event.delta)}\n`;
      }
      if (product === 'claude' && line.startsWith('{')) {
        try {
          const event = JSON.parse(line) as { type?: string; total_cost_usd?: unknown; result?: unknown };
          if (event.type === 'result') {
            if (typeof event.total_cost_usd === 'number') costUsd = event.total_cost_usd;
            if (typeof event.result === 'string') text = event.result;
          }
        } catch {
          // Not JSON; ignore.
        }
      }
    };
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-2000);
    });
    child.stdout.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        take(buffer.slice(0, newline));
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf('\n');
      }
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (buffer.trim()) take(buffer);
      resolve({ frames, text, exitCode: code, timedOut, costUsd, stderr });
    });
    child.on('error', () => {
      clearTimeout(timer);
      resolve({ frames, text, exitCode: null, timedOut, costUsd, stderr });
    });
  });
}
