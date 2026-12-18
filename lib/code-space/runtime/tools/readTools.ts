import { type ToolCall } from '@/lib/agent/providers';
import {
  normalizeContextPath,
  isSecretFilePath,
  safeReadTextFile,
  describeUnreadableFile,
  listRepositoryFiles,
} from '../repoMap';
import { hashContent } from '../patchReview';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import {
  writeAgentArtifact,
  readArtifactRange,
  grepArtifact,
  type AgentArtifactKind,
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
import type { ToolHost } from './host';

/** read_file window when the model gives no range (Claude Code reads up to 2000 lines; we page sooner). */
export const READ_DEFAULT_LINES = 400;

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
  const target = str(call.input.path);
  if (!target) return { content: 'read_file requires "path".', isError: true, recoverable: true };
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
    if (used + entry.length + 1 > MAX_TOOL_OUTPUT - 400 && rendered.length) {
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
  return { content: `${header}\n${rendered.join('\n')}${more}` };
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
  if (!entries) return { content: `Directory not found: ${rel}`, isError: true, recoverable: true };
  const listing = entries
    .filter((entry) => !['node_modules', '.git', '.next', 'dist', 'build'].includes(entry.name))
    .map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name))
    .sort();
  return { content: clip(listing.join('\n') || '(empty)') };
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
  const rg = await searchWithRipgrep(host, ctx.root, query, glob, mode, contextLines);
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
  let rx: RegExp;
  try {
    rx = new RegExp(query, 'i');
  } catch {
    rx = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  }
  const files = await listRepositoryFiles(ctx.root);
  const candidates = glob ? files.filter((file) => matchesGlob(file, glob)) : files;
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
      if (!rx.test(lines[index] ?? '')) continue;
      matchCount += 1;
      fileHits.set(file, (fileHits.get(file) ?? 0) + 1);
      if (mode === 'files') continue;
      const from = Math.max(0, index - contextLines);
      const to = Math.min(lines.length, index + contextLines + 1);
      const snippet = lines
        .slice(from, to)
        .map((line, offset) => `${from + offset + 1}: ${line}`)
        .join('\n');
      blocks.push(`${file}:\n${snippet}`);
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
  );
  return { content: clip(result.output || '(no output)'), isError: result.status === 'failed' };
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
    isError: result.status === 'failed',
    recoverable: registryToolName === 'run_validation_matrix' && result.status === 'failed',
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

export async function readArtifact(
  host: ToolHost,
  call: ToolCall,
  ctx: CodeAgentContext,
): Promise<ToolExecutionResult> {
  const artifact = ctx.artifacts.get(str(call.input.artifactId));
  if (!artifact)
    return {
      content: `Unknown artifactId: ${str(call.input.artifactId)}`,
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
  const artifact = ctx.artifacts.get(str(call.input.artifactId));
  if (!artifact)
    return {
      content: `Unknown artifactId: ${str(call.input.artifactId)}`,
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
): Promise<string | null> {
  const { spawnSync } = await import('node:child_process');
  const args = [
    '--no-config',
    '-i',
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
  for (const exclude of [
    '!.env',
    '!.env.*',
    '!*.pem',
    '!*.key',
    '!id_rsa*',
    '!.npmrc',
    '!.netrc',
    '!.git',
  ])
    args.push('-g', exclude);
  if (glob) args.push('-g', glob);
  args.push('-e', query, '--', '.');
  const result = spawnSync('rg', args, {
    cwd: root,
    encoding: 'utf8',
    timeout: 30_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error || result.status === 127 || result.status === null) return null;
  if (result.status === 1) return `No matches for "${query}".`;
  if (result.status !== 0) return null;
  const lines = (result.stdout ?? '')
    .trim()
    .split('\n')
    .map((line) => line.replace(/^\.\//, ''));
  if (mode === 'files') {
    // rg --count prints "path:count"; match the fallback's "path (count)" format.
    return lines.map((line) => line.replace(/:(\d+)$/, ' ($1)')).join('\n');
  }
  return lines.join('\n');
}
