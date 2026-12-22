import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { wrapSandboxedCommand } from './sandboxRuntime';
import { scrubbedChildEnv } from '@/lib/security/secrets';

/**
 * The project's own formatter and linter, used after an edit (Claude Code runs them from hooks; Cursor reads lints).
 *
 * - Format: the model's text is reshaped to the project's style only when the file was already in that style before
 *   the edit (or is new). A small edit therefore never reformats a file that was not formatted, which would bury the
 *   real change in noise.
 * - Lint: the file is linted twice, with its text from before the edit and after, and only the errors the edit added
 *   are reported; errors that were already there are not the model's to act on (the same rule as the LSP note).
 *
 * Both run a binary the project installed (node_modules/.bin, or ruff / gofmt on PATH), only when the project has a
 * config for it, through the shell sandbox, with the file text on stdin so nothing is written by the tool. A missing,
 * slow or failing tool adds nothing; it never fails an edit. CODE_SPACE_POST_EDIT_TOOLS=off turns both off.
 */
const FORMAT_TIMEOUT_MS = 6_000;
const LINT_TIMEOUT_MS = 12_000;
const MAX_STDIN = 1_000_000;
const MAX_OUTPUT = 2_000_000;
const MAX_ISSUES = 5;
const SLOW_STRIKES = 3;

type ToolId = 'prettier' | 'biome' | 'ruff' | 'gofmt' | 'eslint';
const strikes = new Map<ToolId, number>();

export function resetProjectTooling(): void {
  strikes.clear();
}

function enabled(): boolean {
  const flag = (process.env.CODE_SPACE_POST_EDIT_TOOLS ?? '').trim().toLowerCase();
  return !['off', '0', 'false', 'no'].includes(flag);
}

const JS_EXT = /\.(?:[cm]?[jt]sx?)$/i;

interface FormatterSpec {
  id: 'prettier' | 'biome' | 'ruff' | 'gofmt';
  /** Extensions it formats. */
  ext: RegExp;
  /** Local (node_modules/.bin) or on PATH. */
  source: 'local' | 'path';
  /** Config file names (or package.json keys) that show the project uses it. */
  configs: string[];
  packageKey?: string;
  args: (relPath: string) => string[];
}

const FORMATTERS: FormatterSpec[] = [
  {
    id: 'prettier',
    ext: /\.(?:[cm]?[jt]sx?|json|css|scss|html|vue)$/i,
    source: 'local',
    configs: ['.prettierrc', '.prettierrc.json', '.prettierrc.yml', '.prettierrc.yaml', '.prettierrc.json5', '.prettierrc.js', '.prettierrc.cjs', '.prettierrc.mjs', '.prettierrc.toml', 'prettier.config.js', 'prettier.config.cjs', 'prettier.config.mjs', 'prettier.config.ts'],
    packageKey: 'prettier',
    args: (rel) => ['--stdin-filepath', rel],
  },
  {
    id: 'biome',
    ext: /\.(?:[cm]?[jt]sx?|json|css)$/i,
    source: 'local',
    configs: ['biome.json', 'biome.jsonc'],
    args: (rel) => ['format', `--stdin-file-path=${rel}`],
  },
  {
    id: 'ruff',
    ext: /\.pyi?$/i,
    source: 'path',
    configs: ['ruff.toml', '.ruff.toml'],
    packageKey: 'tool.ruff',
    args: (rel) => ['format', '--stdin-filename', rel, '-'],
  },
  {
    id: 'gofmt',
    ext: /\.go$/i,
    source: 'path',
    configs: ['go.mod'],
    args: () => [],
  },
];

async function exists(file: string): Promise<boolean> {
  return fs.stat(file).then(() => true, () => false);
}

/** Folders from the file's own folder up to the root, nearest first. Never above the root. */
function ancestors(root: string, relPath: string): string[] {
  const folders: string[] = [];
  let dir = path.resolve(root, path.dirname(relPath));
  const top = path.resolve(root);
  for (;;) {
    folders.push(dir);
    if (dir === top || !dir.startsWith(top + path.sep)) break;
    dir = path.dirname(dir);
  }
  return folders.filter((folder) => folder === top || folder.startsWith(top + path.sep));
}

async function hasConfig(folders: string[], names: string[], packageKey?: string): Promise<boolean> {
  for (const folder of folders) {
    for (const name of names) if (await exists(path.join(folder, name))) return true;
    if (packageKey) {
      const raw = await fs.readFile(path.join(folder, packageKey.startsWith('tool.') ? 'pyproject.toml' : 'package.json'), 'utf8').catch(() => '');
      if (packageKey.startsWith('tool.') ? new RegExp(`^\\[${packageKey.replace('.', '\\.')}[.\\]]`, 'm').test(raw) : raw && safeJsonHas(raw, packageKey)) return true;
    }
  }
  return false;
}

function safeJsonHas(raw: string, key: string): boolean {
  try {
    return key in (JSON.parse(raw) as Record<string, unknown>);
  } catch {
    return false;
  }
}

async function findLocalBinary(folders: string[], name: string): Promise<string | null> {
  for (const folder of folders) {
    const file = path.join(folder, 'node_modules', '.bin', name);
    if (await exists(file)) return file;
  }
  return null;
}

async function findOnPath(name: string): Promise<string | null> {
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!dir) continue;
    const file = path.join(dir, name);
    if (await exists(file)) return file;
  }
  return null;
}

interface RunResult {
  code: number | null;
  stdout: string;
}

/** Runs a program in the shell sandbox with `input` on stdin. Resolves null on a timeout, a spawn error or oversized output. */
function runTool(root: string, program: string, args: string[], input: string, timeoutMs: number): Promise<RunResult | null> {
  return new Promise((resolve) => {
    const wrapped = wrapSandboxedCommand(program, args, root);
    let settled = false;
    const finish = (value: RunResult | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const child = spawn(wrapped.command, wrapped.args, { cwd: root, stdio: ['pipe', 'pipe', 'ignore'], env: scrubbedChildEnv(process.env, { NO_COLOR: '1', FORCE_COLOR: '0' }) });
    let stdout = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(null);
    }, timeoutMs);
    timer.unref?.();
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
      if (stdout.length > MAX_OUTPUT) {
        child.kill('SIGKILL');
        finish(null);
      }
    });
    child.on('error', () => finish(null));
    child.on('close', (code) => finish({ code, stdout }));
    child.stdin.on('error', () => undefined);
    child.stdin.end(input);
  });
}

async function resolveFormatter(root: string, relPath: string): Promise<{ spec: FormatterSpec; program: string } | null> {
  const spec = FORMATTERS.find((item) => item.ext.test(relPath));
  // Several formatters share an extension (prettier, biome): the first one the project configures wins.
  const candidates = FORMATTERS.filter((item) => item.ext.test(relPath));
  if (!spec) return null;
  const folders = ancestors(root, relPath);
  for (const candidate of candidates) {
    if ((strikes.get(candidate.id) ?? 0) >= SLOW_STRIKES) continue;
    if (!(await hasConfig(folders, candidate.configs, candidate.packageKey))) continue;
    const program = candidate.source === 'local' ? await findLocalBinary(folders, candidate.id) : await findOnPath(candidate.id);
    if (program) return { spec: candidate, program };
  }
  return null;
}

async function formatText(root: string, relPath: string, tool: { spec: FormatterSpec; program: string }, text: string, timeoutMs: number): Promise<string | null> {
  if (text.length > MAX_STDIN) return null;
  const result = await runTool(root, tool.program, tool.spec.args(relPath), text, timeoutMs);
  if (!result) {
    strikes.set(tool.spec.id, (strikes.get(tool.spec.id) ?? 0) + 1);
    return null;
  }
  if (result.code !== 0 || !result.stdout) return null;
  strikes.set(tool.spec.id, 0);
  return result.stdout;
}

export interface FormatOutcome {
  content: string;
  formatter?: string;
}

/**
 * The text to write for an edit: the model's `after`, reshaped by the project's formatter when the file was already
 * formatted before the edit (or is new). Otherwise `after` unchanged.
 */
export async function formatForProject(root: string, relPath: string, before: string | undefined, after: string, options: { timeoutMs?: number } = {}): Promise<FormatOutcome> {
  if (!enabled()) return { content: after };
  try {
    const tool = await resolveFormatter(root, relPath);
    if (!tool) return { content: after };
    const timeout = options.timeoutMs ?? FORMAT_TIMEOUT_MS;
    if (before !== undefined && before !== '') {
      // Only a file that is already in the project's style is reshaped. Otherwise the whole file would change.
      const settled = await formatText(root, relPath, tool, before, timeout);
      if (settled !== before) return { content: after };
    }
    const formatted = await formatText(root, relPath, tool, after, timeout);
    if (formatted === null || formatted === after) return { content: after };
    return { content: formatted, formatter: tool.spec.id };
  } catch {
    return { content: after };
  }
}

interface LintIssue {
  rule: string;
  message: string;
  line: number;
  column: number;
}

function parseEslint(stdout: string): LintIssue[] | null {
  try {
    const parsed = JSON.parse(stdout) as Array<{ messages?: Array<{ ruleId?: string | null; severity?: number; message?: string; line?: number; column?: number; fatal?: boolean }> }>;
    if (!Array.isArray(parsed)) return null;
    const issues: LintIssue[] = [];
    for (const file of parsed) {
      for (const item of file.messages ?? []) {
        if (item.severity !== 2 || item.fatal) continue;
        issues.push({ rule: item.ruleId ?? '', message: String(item.message ?? ''), line: Number(item.line ?? 1), column: Number(item.column ?? 1) });
      }
    }
    return issues;
  } catch {
    return null;
  }
}

function parseRuff(stdout: string): LintIssue[] | null {
  try {
    const parsed = JSON.parse(stdout) as Array<{ code?: string | null; message?: string; location?: { row?: number; column?: number } }>;
    if (!Array.isArray(parsed)) return null;
    return parsed.map((item) => ({ rule: item.code ?? '', message: String(item.message ?? ''), line: Number(item.location?.row ?? 1), column: Number(item.location?.column ?? 1) }));
  } catch {
    return null;
  }
}

interface LinterSpec {
  id: 'eslint' | 'ruff';
  ext: RegExp;
  source: 'local' | 'path';
  configs: string[];
  packageKey?: string;
  args: (relPath: string) => string[];
  /** Exit codes that still carry a report (a linter exits 1 when it found something). */
  reportCodes: number[];
  parse: (stdout: string) => LintIssue[] | null;
}

const LINTERS: LinterSpec[] = [
  {
    id: 'eslint',
    ext: JS_EXT,
    source: 'local',
    configs: ['eslint.config.js', 'eslint.config.mjs', 'eslint.config.cjs', 'eslint.config.ts', 'eslint.config.mts', 'eslint.config.cts', '.eslintrc', '.eslintrc.js', '.eslintrc.cjs', '.eslintrc.json', '.eslintrc.yml', '.eslintrc.yaml'],
    packageKey: 'eslintConfig',
    args: (rel) => ['--stdin', '--stdin-filename', rel, '--format', 'json'],
    reportCodes: [0, 1],
    parse: parseEslint,
  },
  {
    id: 'ruff',
    ext: /\.pyi?$/i,
    source: 'path',
    configs: ['ruff.toml', '.ruff.toml'],
    packageKey: 'tool.ruff',
    args: (rel) => ['check', '--stdin-filename', rel, '--output-format', 'json', '-'],
    reportCodes: [0, 1],
    parse: parseRuff,
  },
];

const issueKey = (issue: LintIssue) => `${issue.rule}:${issue.message}`;

/** Errors in `after` that `before` did not have. Matched by rule and message with multiplicity, never by line. */
function addedIssues(before: LintIssue[], after: LintIssue[]): LintIssue[] {
  const remaining = new Map<string, number>();
  for (const item of before) remaining.set(issueKey(item), (remaining.get(issueKey(item)) ?? 0) + 1);
  const fresh: LintIssue[] = [];
  for (const item of after) {
    const left = remaining.get(issueKey(item)) ?? 0;
    if (left > 0) remaining.set(issueKey(item), left - 1);
    else fresh.push(item);
  }
  return fresh;
}

async function lintText(root: string, relPath: string, program: string, spec: LinterSpec, text: string, timeoutMs: number): Promise<LintIssue[] | null> {
  if (text.length > MAX_STDIN) return null;
  const result = await runTool(root, program, spec.args(relPath), text, timeoutMs);
  if (!result) {
    strikes.set(spec.id, (strikes.get(spec.id) ?? 0) + 1);
    return null;
  }
  if (result.code === null || !spec.reportCodes.includes(result.code)) return null;
  const issues = spec.parse(result.stdout);
  if (issues) strikes.set(spec.id, 0);
  return issues;
}

/** The note to add to an edit result: errors from the project's linter that this edit introduced, or ''. */
export async function lintNoteForEdit(root: string, relPath: string, before: string | undefined, after: string, options: { timeoutMs?: number } = {}): Promise<string> {
  if (!enabled()) return '';
  try {
    const spec = LINTERS.find((item) => item.ext.test(relPath));
    if (!spec || (strikes.get(spec.id) ?? 0) >= SLOW_STRIKES) return '';
    const folders = ancestors(root, relPath);
    if (!(await hasConfig(folders, spec.configs, spec.packageKey))) return '';
    const program = spec.source === 'local' ? await findLocalBinary(folders, spec.id) : await findOnPath(spec.id);
    if (!program) return '';
    const timeout = options.timeoutMs ?? LINT_TIMEOUT_MS;
    const [current, baseline] = await Promise.all([
      lintText(root, relPath, program, spec, after, timeout),
      before === undefined || before === '' ? Promise.resolve([] as LintIssue[]) : lintText(root, relPath, program, spec, before, timeout),
    ]);
    // Without both results the comparison is unsafe: every old error would look new.
    if (!current || !baseline) return '';
    const fresh = addedIssues(baseline, current);
    if (!fresh.length) return '';
    return [
      `New ${spec.id} errors this edit introduced in ${relPath} (the edit is applied; fix them, or ignore them only if a later edit in your plan resolves them):`,
      ...fresh.slice(0, MAX_ISSUES).map((issue) => `- ${relPath}:${issue.line}:${issue.column}${issue.rule ? ` [${issue.rule}]` : ''} ${issue.message}`),
      ...(fresh.length > MAX_ISSUES ? [`- … and ${fresh.length - MAX_ISSUES} more`] : []),
    ].join('\n');
  } catch {
    return '';
  }
}
