import { type ToolCall } from '@/lib/agent/providers';
import {
  normalizeContextPath,
  isSecretFilePath,
  safeReadTextFile,
  describeUnreadableFile,
  listRepositoryFiles,
  readLargeTextRange,
} from '../repoMap';
import { hashContent } from '../patchReview';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import {
  writeAgentArtifact,
  readArtifactRange,
  grepArtifact,
  type AgentArtifactKind,
  artifactFileStem,
  findSavedArtifact,
} from '@/lib/code-space/agent/artifacts';
import { traceDependencyEdges } from '../dependencyTrace';
import { type TerminalCommand } from '../terminalPolicy';
import {
  formatAutonomyBlockedToolMessage,
  isAutonomyPolicyFailureRecoverable,
} from '../autonomyPolicy';
import { clipHeadTail } from '../outputClip';
import { parseLintOutput } from '../lintService';
import { CodeAgentContext, ToolExecutionResult } from './context';
import { MAX_TOOL_OUTPUT, clip, str } from './shared';
import { redactSecretText } from '@/lib/security/secrets';
import { loadNestedInstructions } from '../instructionLoader';
import type { ToolHost } from './host';

/** read_file window when the model gives no range (Claude Code and OpenCode read up to 2000 lines). */
export const READ_DEFAULT_LINES = 2_000;

/**
 * read_file output cap in characters (about 12k tokens). Larger than the generic tool cap because a
 * whole file in one read saves a turn per page; the window still ends on a line boundary and says
 * where to continue.
 */
export const READ_MAX_OUTPUT = 48_000;

const num = (value: unknown): number | undefined => {
  const n = typeof value === 'string' && value.trim() ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
};

/**
 * Accept the range names models actually send: startLine/endLine, line_start/line_end,
 * start_line/end_line, and Claude Code's offset (first line) plus limit (line count).
 * Root Cause vs Logic: unrecognised names were ignored, so a model asking for lines 900-960 got
 * lines 1-400 and paid another turn.
 */
export function normaliseReadRange(input: Record<string, unknown>): { startLine?: number; endLine?: number } {
  const startLine = num(input.startLine) ?? num(input.line_start) ?? num(input.start_line) ?? num(input.offset) ?? num(input.start);
  let endLine = num(input.endLine) ?? num(input.line_end) ?? num(input.end_line) ?? num(input.end);
  const limit = num(input.limit) ?? num(input.lines);
  if (endLine === undefined && limit !== undefined) endLine = (startLine ?? 1) + Math.max(1, limit) - 1;
  return { startLine, endLine };
}

export const READ_MAX_LINE_CHARS = 2_000;

export const MAX_SEARCH_FILE_BYTES = 200_000;

export const MAX_SEARCH_MATCHES = 80;

/**
 * Glob match for the JS search fallback (M2): supports **, *, ?, {a,b} and character classes,
 * anchored to the whole path. A pattern with no "/" matches the basename, like ripgrep's -g.
 */
export function matchesGlob(file: string, glob: string): boolean {
  const pattern = glob.replace(/^\.\//, '');
  const target = pattern.includes('/') ? file : (file.split('/').pop() ?? file);
  let source = '';
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index]!;
    if (char === '*') {
      if (pattern[index + 1] === '*') {
        const slash = pattern[index + 2] === '/';
        source += slash ? '(?:.*/)?' : '.*';
        index += slash ? 2 : 1;
      } else {
        source += '[^/]*';
      }
    } else if (char === '?') {
      source += '[^/]';
    } else if (char === '{') {
      const close = pattern.indexOf('}', index);
      if (close === -1) {
        source += '\\{';
        continue;
      }
      const options = pattern
        .slice(index + 1, close)
        .split(',')
        .map((option) => option.replace(/[.+^$()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*'));
      source += `(?:${options.join('|')})`;
      index = close;
    } else if (char === '[') {
      const close = pattern.indexOf(']', index);
      if (close === -1) source += '\\[';
      else {
        source += pattern.slice(index, close + 1).replace(/^\[!/, '[^');
        index = close;
      }
    } else {
      source += char.replace(/[.+^$()|\\}]/g, '\\$&');
    }
  }
  try {
    return new RegExp(`^${source}$`).test(target);
  } catch {
    return target.includes(pattern.replace(/[*?]/g, ''));
  }
}

export async function readFile(
  host: ToolHost,
  call: ToolCall,
  ctx: CodeAgentContext,
): Promise<ToolExecutionResult> {
  const target = str(call.input.path) || str(call.input.file_path) || str(call.input.file);
  if (!target) return { content: 'read_file requires "path".', isError: true, recoverable: true };
  call = { ...call, input: { ...call.input, ...normaliseReadRange(call.input) } };
  const normalized = normalizeContextPath(target);
  if (isSecretFilePath(normalized)) {
    // Root Cause vs Logic: reading .env or key files sent live secrets into the model prompt and
    // run transcripts. Secrets stay on disk; the agent can read the *.example template instead.
    return {
      content: `Refusing to read ${normalized}: it holds secrets. Read a template such as .env.example, or ask the user for the variable names.`,
      isError: true,
      recoverable: true,
    };
  }
  // Overlay: if this run already proposed (but did not write) changes to this file, serve the
  // pending proposed content so the model stacks subsequent edits onto its own latest proposal.
  const proposed = ctx.proposedLedger.get(normalized);
  const content = proposed ? proposed.afterContent : await safeReadTextFile(ctx.root, target);
  if (content == null) {
    // Too big to load whole: serve the requested line range by streaming instead of refusing.
    const wantStart = typeof call.input.startLine === 'number' ? Math.max(1, Math.floor(call.input.startLine)) : 1;
    // Files too big to load whole are streamed in smaller pages that fit the generic output cap.
    const LARGE_FILE_WINDOW = 400;
    const wantEnd = typeof call.input.endLine === 'number' ? Math.max(wantStart, Math.floor(call.input.endLine)) : wantStart + LARGE_FILE_WINDOW - 1;
    const range = await readLargeTextRange(ctx.root, target, wantStart, Math.min(wantEnd, wantStart + LARGE_FILE_WINDOW * 5 - 1));
    if (range) {
      ctx.readFiles.add(normalized);
      await ctx.emitRuntime('file.read', { path: target, range: [range.from, range.to] });
      const numbered = range.text.split('\n').map((line, offset) => `${range.from + offset}: ${line}`).join('\n');
      return {
        content: clip(
          `${normalized} is a large file, so only lines ${range.from}-${range.to} are shown${range.more ? `; pass startLine ${range.to + 1} for the next part, or use search_text to find a line` : ''}. It cannot be edited from a partial view: use a narrow command or tool.\n${redactSecretText(numbered)}`,
        ),
      };
    }
    return {
      content: `Cannot read ${target}: ${await describeUnreadableFile(ctx.root, target)}.`,
      isError: true,
      recoverable: true,
    };
  }
  ctx.readFiles.add(normalized);
  await ctx.emitRuntime('file.read', { path: target });
  const lines = content.split('\n');
  ctx.contextLedger?.add({
    kind: 'file_read',
    path: normalized,
    summary: `Read ${normalized} (${lines.length} lines)`,
    status: 'completed',
  });
  const start =
    typeof call.input.startLine === 'number' ? Math.max(1, Math.floor(call.input.startLine)) : 1;
  const defaultEnd = Math.min(lines.length, start + READ_DEFAULT_LINES - 1);
  let end =
    typeof call.input.endLine === 'number'
      ? Math.min(lines.length, Math.max(start, Math.floor(call.input.endLine)))
      : defaultEnd;
  ctx.readHashes ??= new Map();
  ctx.readHashes.set(normalized, hashContent(content));
  // Fit the window to the output cap on line boundaries, so the model always knows where to resume.
  const rendered: string[] = [];
  let used = 0;
  for (let line = start; line <= end; line += 1) {
    const raw = lines[line - 1] ?? '';
    const text =
      raw.length > READ_MAX_LINE_CHARS
        ? `${raw.slice(0, READ_MAX_LINE_CHARS)}…[line truncated]`
        : raw;
    const entry = `${line}\t${text}`;
    if (used + entry.length + 1 > READ_MAX_OUTPUT - 400 && rendered.length) {
      end = line - 1;
      break;
    }
    rendered.push(entry);
    used += entry.length + 1;
  }
  const more =
    end < lines.length
      ? `\n[${lines.length - end} more lines; continue with startLine=${end + 1}]`
      : '';
  const header = proposed
    ? `${target} [pending proposed content — not yet written to disk] (lines ${start}-${end} of ${lines.length}):`
    : `${target} (lines ${start}-${end} of ${lines.length}):`;
  // Folder-scoped rules apply to files below them; show them the first time the agent reads there.
  ctx.surfacedInstructions ??= new Set();
  const nested = await loadNestedInstructions(ctx.root, normalized, ctx.surfacedInstructions);
  const rules = nested.length
    ? `\n\n[Project rules that apply to files under this folder; follow them]\n${nested.map((item) => `--- ${item.path} ---\n${item.content.slice(0, 4_000)}`).join('\n\n')}`
    : '';
  return { content: `${header}\n${rendered.join('\n')}${more}${rules}` };
}

export async function listFiles(
  host: ToolHost,
  call: ToolCall,
  ctx: CodeAgentContext,
): Promise<ToolExecutionResult> {
  const rel = normalizeContextPath(str(call.input.path) || '.');
  const recursive = call.input.recursive === true;
  if (recursive) {
    const all = await listRepositoryFiles(ctx.root);
    const prefix = rel === '.' || rel === '' ? '' : `${rel}/`;
    const matches = all.filter((file) => !prefix || file.startsWith(prefix)).slice(0, 500);
    return { content: clip(matches.join('\n') || '(no files)') };
  }
  const dir = path.resolve(ctx.root, rel === '.' ? '' : rel);
  if (dir !== ctx.root && !dir.startsWith(`${ctx.root}${path.sep}`))
    return { content: 'Path escapes workspace root.', isError: true, recoverable: true };
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => null);
  if (!entries) {
    // Say where things are instead of a bare miss: models guess "root", "home/user" or "/app" and then
    // spend turns probing. The top level of the project costs one directory read.
    const top = await fs.readdir(ctx.root, { withFileTypes: true }).catch(() => []);
    const shown = top
      .filter((entry) => !['node_modules', '.git', '.next', 'dist', 'build'].includes(entry.name))
      .slice(0, 40)
      .map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name))
      .join(', ');
    return {
      content: `Directory not found: ${rel}. Paths are relative to the project root ("."), which contains: ${shown || '(empty)'}`,
      isError: true,
      recoverable: true,
    };
  }
  const listing = entries
    .filter((entry) => !['node_modules', '.git', '.next', 'dist', 'build'].includes(entry.name))
    .map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name))
    .sort();
  return { content: clip(listing.join('\n') || '(empty)') };
}

/** Default and ceiling for a glob result page (Claude Code truncates at 100; we page instead). */
const GLOB_DEFAULT_LIMIT = 200;
const GLOB_MAX_LIMIT = 1000;

/**
 * Find files by name pattern, newest first, so the files a model has just touched or that a recent
 * change produced surface before untouched ones. Secret files never appear in the listing.
 */
export async function globFiles(
  host: ToolHost,
  call: ToolCall,
  ctx: CodeAgentContext,
): Promise<ToolExecutionResult> {
  void host;
  const pattern = str(call.input.pattern);
  if (!pattern) return { content: 'glob requires "pattern", for example "src/**/*.test.ts".', isError: true, recoverable: true };
  const base = normalizeContextPath(str(call.input.path) || '.');
  const prefix = base === '.' || base === '' ? '' : `${base.replace(/\/+$/, '')}/`;
  const limit = Math.max(1, Math.min(GLOB_MAX_LIMIT, Math.floor(Number(call.input.limit ?? GLOB_DEFAULT_LIMIT)) || GLOB_DEFAULT_LIMIT));
  const offset = Math.max(0, Math.floor(Number(call.input.offset ?? 0)) || 0);
  const all = await listRepositoryFiles(ctx.root);
  const hits = all.filter(
    (file) => (!prefix || file.startsWith(prefix)) && !isSecretFilePath(file) && matchesGlob(prefix ? file.slice(prefix.length) : file, pattern),
  );
  if (!hits.length) return { content: `No files match "${pattern}"${prefix ? ` under ${base}` : ''}.` };
  const stamped = await Promise.all(
    hits.map(async (file) => ({ file, mtime: (await fs.stat(path.join(ctx.root, file)).catch(() => null))?.mtimeMs ?? 0 })),
  );
  stamped.sort((a, b) => b.mtime - a.mtime || a.file.localeCompare(b.file));
  const page = stamped.slice(offset, offset + limit).map((entry) => entry.file);
  const more = stamped.length - offset - page.length;
  return {
    content: clip(
      `${page.join('\n')}${more > 0 ? `\n…[${more} more; call glob again with offset=${offset + page.length}]` : ''}`,
    ),
  };
}

export async function searchText(
  host: ToolHost,
  call: ToolCall,
  ctx: CodeAgentContext,
): Promise<ToolExecutionResult> {
  const query = str(call.input.query);
  if (!query) return { content: 'search_text requires "query".', isError: true, recoverable: true };
  const glob = str(call.input.glob);
  const mode = str(call.input.mode) === 'content' ? 'content' : 'files';
  const contextLines =
    typeof call.input.contextLines === 'number'
      ? Math.max(0, Math.min(6, Math.floor(call.input.contextLines)))
      : 1;
  const caseSensitive = call.input.caseSensitive === true;
  const rgRaw = await searchWithRipgrep(host, ctx.root, query, glob, mode, contextLines, ctx.signal, caseSensitive);
  // A value that matches the query must not carry a live key into the model thread, the event log
  // or an artifact; the same redactor guards terminal output and persisted events.
  const rg = rgRaw === null ? null : redactSecretText(rgRaw);
  if (rg !== null) {
    if (rg.length <= MAX_TOOL_OUTPUT) return { content: rg };
    const artifact = await writeAgentArtifact({
      projectRoot: ctx.root,
      runId: ctx.runId,
      kind: 'grep_result',
      content: rg,
      summary: `search_text ${query}`,
    });
    ctx.artifacts.set(artifact.artifactId, artifact);
    return {
      content: `${rg.slice(0, MAX_TOOL_OUTPUT)}\n…[truncated; read full search output via read_artifact id=${artifact.artifactId} or grep_artifact]`,
    };
  }
  if (hasNestedQuantifier(query)) {
    return {
      content: `Pattern "${query}" has a nested quantifier (for example (a+)+) that can run for minutes in the in-process fallback. Rewrite it without nesting or escape it as a literal.`,
      isError: true,
      recoverable: true,
    };
  }
  let rx: RegExp;
  try {
    rx = new RegExp(query, caseSensitive ? '' : 'i');
  } catch {
    rx = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), caseSensitive ? '' : 'i');
  }
  const files = await listRepositoryFiles(ctx.root);
  const candidates = (glob ? files.filter((file) => matchesGlob(file, glob)) : files).filter((file) => !isSecretFilePath(file));
  const fileHits = new Map<string, number>();
  const blocks: string[] = [];
  let matchCount = 0;
  // M2: the fallback runs a model-supplied regex in-process; bound its wall time so a
  // catastrophic pattern cannot stall the server.
  const deadline = Date.now() + 5_000;
  let timedOut = false;
  for (const file of candidates) {
    if (matchCount >= MAX_SEARCH_MATCHES) break;
    if (Date.now() > deadline || ctx.signal?.aborted) {
      timedOut = true;
      break;
    }
    const content = await safeReadTextFile(ctx.root, file);
    if (content == null || content.length > MAX_SEARCH_FILE_BYTES) continue;
    const lines = content.split('\n');
    for (let index = 0; index < lines.length && matchCount < MAX_SEARCH_MATCHES; index += 1) {
      if (index % 2000 === 1999 && Date.now() > deadline) {
        timedOut = true;
        break;
      }
      // Bound the work a single line can cost the regex engine.
      if (!rx.test((lines[index] ?? '').slice(0, MAX_REGEX_LINE_CHARS))) continue;
      matchCount += 1;
      fileHits.set(file, (fileHits.get(file) ?? 0) + 1);
      if (mode === 'files') continue;
      const from = Math.max(0, index - contextLines);
      const to = Math.min(lines.length, index + contextLines + 1);
      const snippet = lines
        .slice(from, to)
        .map((line, offset) => `${from + offset + 1}: ${line.length > 400 ? `${line.slice(0, 400)}…` : line}`)
        .join('\n');
      blocks.push(`${file}:\n${redactSecretText(snippet)}`);
    }
  }
  const partial = timedOut ? '\n[search stopped after 5s; narrow the query or add a glob]' : '';
  if (mode === 'files') {
    const listing = [...fileHits.entries()].map(([file, count]) => `${file} (${count})`).join('\n');
    return { content: (listing || `No matches for "${query}".`) + partial };
  }
  await ctx.emitRuntime('tool.completed', { tool: 'search_text', matches: matchCount });
  const rendered = blocks.length
    ? `${matchCount} match(es):\n\n${blocks.join('\n\n')}`
    : `No matches for "${query}".`;
  if (rendered.length > MAX_TOOL_OUTPUT) {
    const artifact = await writeAgentArtifact({
      projectRoot: ctx.root,
      runId: ctx.runId,
      kind: 'grep_result',
      content: rendered,
      summary: `search_text ${query}: ${matchCount} match(es)`,
    });
    ctx.artifacts.set(artifact.artifactId, artifact);
    return {
      content: `${rendered.slice(0, MAX_TOOL_OUTPUT)}\n…[truncated; read full search output via read_artifact id=${artifact.artifactId} or grep_artifact]`,
    };
  }
  return { content: rendered };
}

const MAX_REGEX_LINE_CHARS = 4_000;

/** True for the classic catastrophic shape: a group containing a quantifier that is itself quantified, e.g. (a+)+ or (.*)*. */
export function hasNestedQuantifier(pattern: string): boolean {
  return /\((?:[^()\\]|\\.)*[+*](?:[^()\\]|\\.)*\)[+*{]/.test(pattern);
}

export async function repoMap(host: ToolHost, ctx: CodeAgentContext): Promise<ToolExecutionResult> {
  const files = await listRepositoryFiles(ctx.root);
  const topDirs = new Map<string, number>();
  const extensions = new Map<string, number>();
  for (const file of files) {
    const top = file.includes('/') ? `${file.split('/')[0]}/` : '(root)';
    topDirs.set(top, (topDirs.get(top) ?? 0) + 1);
    const ext = file.split('.').pop() ?? '';
    if (ext) extensions.set(ext, (extensions.get(ext) ?? 0) + 1);
  }
  const fmt = (map: Map<string, number>) =>
    Array.from(map.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 12)
      .map(([key, count]) => `${key} (${count})`)
      .join(', ');
  let pkgInfo = 'none';
  const pkgRaw = await safeReadTextFile(ctx.root, 'package.json');
  if (pkgRaw) {
    try {
      const pkg = JSON.parse(pkgRaw) as {
        scripts?: Record<string, string>;
        packageManager?: string;
      };
      pkgInfo = `scripts: ${Object.keys(pkg.scripts ?? {}).join(', ') || '(none)'}; packageManager: ${pkg.packageManager ?? 'unknown'}`;
    } catch {
      pkgInfo = 'package.json present but unparseable';
    }
  }
  return {
    content: clip(
      [
        `Files: ${files.length}`,
        `Top directories: ${fmt(topDirs)}`,
        `Languages by extension: ${fmt(extensions)}`,
        `package.json: ${pkgInfo}`,
      ].join('\n'),
    ),
  };
}

export async function dependencyTrace(
  host: ToolHost,
  call: ToolCall,
  ctx: CodeAgentContext,
): Promise<ToolExecutionResult> {
  const paths = Array.isArray(call.input.paths)
    ? call.input.paths.filter((p): p is string => typeof p === 'string')
    : [];
  if (!paths.length)
    return { content: 'dependency_trace requires "paths".', isError: true, recoverable: true };
  const candidates = await listRepositoryFiles(ctx.root);
  const trace = await traceDependencyEdges({ root: ctx.root, candidates, selected: paths });
  const edges = trace.edges
    .slice(0, 100)
    .map((edge) => `${edge.reason}: ${edge.from} -> ${edge.to}`);
  return {
    content: clip(
      edges.length
        ? `Related files: ${Array.from(trace.files).join(', ')}\n\nEdges:\n${edges.join('\n')}`
        : 'No local dependency edges found for those paths.',
    ),
  };
}

export async function git(
  host: ToolHost,
  args: string[],
  ctx: CodeAgentContext,
  options: { allowRisky?: boolean; requireRepo?: boolean } = {},
): Promise<ToolExecutionResult> {
  const probe: TerminalCommand = {
    kind: 'explore',
    command: 'git',
    args: ['rev-parse', '--is-inside-work-tree'],
    cwd: ctx.root,
    reason: 'Check whether the workspace is git-managed.',
    timeoutMs: 30_000,
  };
  const probeResult = await ctx.terminal.run(probe, ctx.root, ctx.signal);
  if (probeResult.status === 'failed' || !/\btrue\b/i.test(probeResult.output)) {
    // A read (status, diff) can fall back to the change ledger; a write has nothing to act on and must say so.
    if (options.requireRepo) return { content: 'Workspace is not a git repository, so nothing was done. Run `git init` first if you want version control.', isError: true, recoverable: true };
    return { content: 'Workspace is not git-managed; using Code Space change ledger for diffs.' };
  }

  const command: TerminalCommand = {
    kind: 'explore',
    command: 'git',
    args,
    cwd: ctx.root,
    reason: 'Read git state for the agent.',
    timeoutMs: 30_000,
  };
  const result = await ctx.terminal.runStreaming(
    command,
    ctx.root,
    async (chunk) => {
      await ctx.emit({
        type: 'terminal_chunk',
        chunk: chunk.chunk,
        stream: chunk.stream,
        command: chunk.command,
      });
      await ctx.emitRuntime('terminal.output', {
        command: chunk.command,
        stream: chunk.stream,
        chunk: chunk.chunk,
      });
    },
    ctx.signal,
    { allowRisky: options.allowRisky },
  );
  return { content: clip(result.output || '(no output)'), isError: result.status !== 'passed' };
}

export function toolScript(host: ToolHost, ...segments: string[]): string {
  return path.join(process.cwd(), 'tools', ...segments);
}

export async function runToolScript(
  host: ToolHost,
  ctx: CodeAgentContext,
  registryToolName: string,
  command: TerminalCommand,
  artifactKind: AgentArtifactKind,
): Promise<ToolExecutionResult> {
  const decision = host.decide(registryToolName, ctx.autonomy);
  if (decision.permission === 'blocked') {
    return {
      content: formatAutonomyBlockedToolMessage(registryToolName, ctx.autonomy, decision.reason),
      isError: true,
      recoverable: isAutonomyPolicyFailureRecoverable(ctx.autonomy, decision.permission),
    };
  }
  if (decision.permission === 'approval_required') {
    const parked = await host.parkApproval(
      {
        id: `script:${ctx.runId}:${registryToolName}`,
        name: registryToolName,
        input: { command: command.command, args: command.args },
      },
      ctx,
      registryToolName,
      decision.reason,
    );
    if (parked) return parked;
  }
  const result = await ctx.terminal.run(command, ctx.root, ctx.signal);
  const artifact = await writeAgentArtifact({
    projectRoot: ctx.root,
    runId: ctx.runId,
    kind: artifactKind,
    content: result.output,
    summary: `${registryToolName}: ${result.status}`,
  });
  ctx.artifacts.set(artifact.artifactId, artifact);
  const preview = clipHeadTail(result.output, MAX_TOOL_OUTPUT, artifact.artifactId);
  return {
    content: `[${result.status}] ${result.command}\nartifactId: ${artifact.artifactId}\n\n${preview || '(no output)'}`,
    isError: result.status !== 'passed',
    recoverable: result.status === 'skipped' || (registryToolName === 'run_validation_matrix' && result.status === 'failed'),
    command: result.command,
    artifactId: artifact.artifactId,
  };
}

export async function harnessContext(
  host: ToolHost,
  call: ToolCall,
  ctx: CodeAgentContext,
): Promise<ToolExecutionResult> {
  const mode = ['audit', 'pack', 'docs'].includes(str(call.input.mode))
    ? str(call.input.mode)
    : 'audit';
  const args = [
    toolScript(host, 'context-harness', 'harness.py'),
    '--root',
    ctx.root,
    '--mode',
    mode,
  ];
  if (str(call.input.library)) args.push('--library', str(call.input.library));
  if (str(call.input.query)) args.push('--query', str(call.input.query));
  if (typeof call.input.maxChars === 'number')
    args.push(
      '--max-chars',
      String(Math.max(1000, Math.min(30_000, Math.floor(call.input.maxChars)))),
    );
  return runToolScript(
    host,
    ctx,
    'harness_context',
    {
      kind: 'explore',
      command: 'python3',
      args,
      cwd: ctx.root,
      reason: 'Gather repository or documentation context for the agent.',
      timeoutMs: 120_000,
    },
    'docs_page',
  );
}

export async function scanCodeQuality(
  host: ToolHost,
  call: ToolCall,
  ctx: CodeAgentContext,
): Promise<ToolExecutionResult> {
  const mode = ['all', 'semgrep', 'ast-grep', 'duplication', 'secrets'].includes(
    str(call.input.mode),
  )
    ? str(call.input.mode)
    : 'all';
  const args = [toolScript(host, 'quality-scan', 'scan.py'), '--root', ctx.root, '--mode', mode];
  if (str(call.input.pattern)) args.push('--pattern', str(call.input.pattern));
  if (str(call.input.lang)) args.push('--lang', str(call.input.lang));
  if (typeof call.input.maxChars === 'number')
    args.push(
      '--max-chars',
      String(Math.max(1000, Math.min(30_000, Math.floor(call.input.maxChars)))),
    );
  return runToolScript(
    host,
    ctx,
    'scan_code_quality',
    {
      kind: 'lint',
      command: 'python3',
      args,
      cwd: ctx.root,
      reason: 'Run optional quality scanners for the agent.',
      timeoutMs: 180_000,
    },
    'terminal_log',
  );
}

export async function runValidationMatrix(
  host: ToolHost,
  call: ToolCall,
  ctx: CodeAgentContext,
): Promise<ToolExecutionResult> {
  const scope = ['all', 'node', 'python', 'go', 'rust'].includes(str(call.input.scope))
    ? str(call.input.scope)
    : 'all';
  const args = [
    toolScript(host, 'validation-matrix', 'validate.py'),
    '--root',
    ctx.root,
    '--scope',
    scope,
  ];
  const changedPaths = Array.isArray(call.input.changedPaths)
    ? call.input.changedPaths.filter((item): item is string => typeof item === 'string')
    : [];
  for (const changedPath of changedPaths.slice(0, 20)) args.push('--changed-path', changedPath);
  if (call.input.dryRun === true) args.push('--dry-run');
  if (typeof call.input.timeoutMs === 'number')
    args.push(
      '--timeout',
      String(
        Math.max(
          10,
          Math.min(600, Math.floor(call.input.timeoutMs / 1000 || call.input.timeoutMs)),
        ),
      ),
    );
  return runToolScript(
    host,
    ctx,
    'run_validation_matrix',
    {
      kind: 'test',
      command: 'python3',
      args,
      cwd: ctx.root,
      reason: 'Run detected validation commands.',
      timeoutMs: 240_000,
    },
    'terminal_log',
  );
}

/** This run's artifact by id, matching the file-name form too, else one an earlier run saved. */
async function lookupArtifact(ctx: CodeAgentContext, id: string): Promise<{ artifactId: string; path: string } | null> {
  if (!id) return null;
  const direct = ctx.artifacts.get(id);
  if (direct) return direct;
  const stem = artifactFileStem(id);
  for (const artifact of ctx.artifacts.values()) if (artifactFileStem(artifact.artifactId) === stem) return artifact;
  return findSavedArtifact(ctx.root, id);
}

export async function readArtifact(
  host: ToolHost,
  call: ToolCall,
  ctx: CodeAgentContext,
): Promise<ToolExecutionResult> {
  const artifact = await lookupArtifact(ctx, str(call.input.artifactId));
  if (!artifact)
    return {
      content: `Unknown artifactId: ${str(call.input.artifactId)}. Use the id exactly as a tool result printed it (artifact:...).`,
      isError: true,
      recoverable: true,
    };
  const range = await readArtifactRange(
    artifact.path,
    Number(call.input.startLine) || 1,
    Number(call.input.endLine) || 80,
  );
  return {
    content: clip(
      `${artifact.artifactId} (lines ${range.startLine}-${range.endLine} of ${range.lineCount}):\n${range.content}`,
    ),
  };
}

export async function grepArtifactTool(
  host: ToolHost,
  call: ToolCall,
  ctx: CodeAgentContext,
): Promise<ToolExecutionResult> {
  const artifact = await lookupArtifact(ctx, str(call.input.artifactId));
  if (!artifact)
    return {
      content: `Unknown artifactId: ${str(call.input.artifactId)}. Use the id exactly as a tool result printed it (artifact:...).`,
      isError: true,
      recoverable: true,
    };
  const pattern = str(call.input.pattern);
  if (!pattern)
    return { content: 'grep_artifact requires "pattern".', isError: true, recoverable: true };
  const result = await grepArtifact(
    artifact.path,
    pattern,
    typeof call.input.contextLines === 'number' ? call.input.contextLines : 3,
  );
  const rendered = result.matches.map((match) => `L${match.line}: ${match.text}`).join('\n');
  return { content: clip(rendered || `No matches for "${pattern}" in ${artifact.artifactId}.`) };
}

export function readLints(
  host: ToolHost,
  call: ToolCall,
  ctx: CodeAgentContext,
): ToolExecutionResult {
  const files = Array.isArray(call.input.files)
    ? call.input.files.map(String)
    : [...ctx.ledger.keys()];
  const diagnostics = parseLintOutput(str(call.input.output), files[0]);
  void ctx.emit({ type: 'lint_errors', filePath: files[0] || 'workspace', errors: diagnostics });
  return {
    content: diagnostics.length
      ? diagnostics
          .map((item) => `${item.file}:${item.line}:${item.col} ${item.severity} ${item.message}`)
          .join('\n')
      : 'No lint diagnostics parsed.',
  };
}

/**
 * Root Cause vs Logic: the query went to rg as a bare argument, so "--pre=/bin/sh" ran an
 * executable per file without approval. The pattern now always follows `-e`, options end with
 * `--`, user rg config is ignored, secrets files are excluded and the run is time-boxed.
 */
export async function searchWithRipgrep(
  host: ToolHost,
  root: string,
  query: string,
  glob: string,
  mode: 'files' | 'content',
  contextLines = 0,
  signal?: AbortSignal,
  caseSensitive = false,
): Promise<string | null> {
  void host;
  const { spawn } = await import('node:child_process');
  const args = [
    '--no-config',
    caseSensitive ? '-s' : '-i',
    '--max-columns',
    '400',
    '--max-filesize',
    '1M',
    '--max-count',
    String(MAX_SEARCH_MATCHES),
  ];
  args.push(
    ...(mode === 'files'
      ? ['--count']
      : ['-n', ...(contextLines ? ['-C', String(contextLines)] : [])]),
  );
  for (const exclude of RG_SECRET_EXCLUDES) args.push('-g', exclude);
  if (glob) args.push('-g', glob);
  args.push('-e', query, '--', '.');

  // Async so a model-supplied pattern cannot freeze the server's event loop (spawnSync did for up to
  // 30s), and tied to the run's signal so Stop kills ripgrep instead of waiting it out.
  const outcome = await new Promise<{ status: number | null; stdout: string; failed: boolean }>((resolve) => {
    let stdout = '';
    let overflow = false;
    const child = spawn('rg', args, { cwd: root, stdio: ['ignore', 'pipe', 'ignore'], signal });
    const timer = setTimeout(() => child.kill('SIGKILL'), 30_000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
      if (stdout.length > 16 * 1024 * 1024) {
        overflow = true;
        child.kill('SIGKILL');
      }
    });
    child.on('error', () => {
      clearTimeout(timer);
      resolve({ status: null, stdout: '', failed: true });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ status: overflow ? 0 : code, stdout, failed: false });
    });
  });
  if (signal?.aborted) return 'Search cancelled.';
  if (outcome.failed || outcome.status === 127 || outcome.status === null) return null;
  if (outcome.status === 1) return `No matches for "${query}".`;
  if (outcome.status !== 0) return null;
  const lines = outcome.stdout
    .trim()
    .split('\n')
    .map((line) => line.replace(/^\.\//, ''));
  if (mode === 'files') {
    // rg --count prints "path:count"; match the fallback's "path (count)" format.
    return lines.map((line) => line.replace(/:(\d+)$/, ' ($1)')).join('\n');
  }
  return lines.join('\n');
}

/** Files ripgrep must never read: the content search would otherwise echo their secrets to the model. */
export const RG_SECRET_EXCLUDES = [
  '!.env',
  '!.env.*',
  '!*.pem',
  '!*.key',
  '!*.p12',
  '!*.pfx',
  '!*.keystore',
  '!*.jks',
  '!id_rsa*',
  '!id_ed25519*',
  '!id_ecdsa*',
  '!.npmrc',
  '!.netrc',
  '!.pypirc',
  '!.git-credentials',
  '!credentials',
  '!credentials.*',
  '!.aws/**',
  '!.ssh/**',
  '!.git',
];
