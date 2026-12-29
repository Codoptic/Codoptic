import { redactSecretText } from '@/lib/security/secrets';
import { referencesTokenLocation } from '@/lib/security/tokenReference';
export interface TerminalCommand {
  /** Upper bound for timeoutMs for this command; the default is the foreground limit (audit TM-12). */
  maxTimeoutMs?: number;
  kind:
    | 'explore'
    | 'shell'
    | 'script'
    | 'syntax'
    | 'format'
    | 'test'
    | 'typecheck'
    | 'lint'
    | 'build'
    | 'e2e';
  command: string;
  args: string[];
  cwd?: string;
  reason: string;
  timeoutMs?: number;
  /** What to show for this command (a shell line run through bash -c shows as the line itself). */
  display?: string;
}

const RISKY_COMMAND_PATTERN = /\b(rm\s+-rf|git\s+push|npm\s+install|pnpm\s+add|yarn\s+add|bun\s+add|prisma\s+migrate|drop\s+database|curl\s+.*\|\s*sh)\b/i;
const CIRCUIT_BREAKER_PATTERN = /\b(rm\s+-rf\s+(?:\/|~|"\$HOME"|\$HOME|\*))|:\(\)\s*\{\s*:\|\:&\s*\}/i;

/** Programs that run arbitrary code or change identity: always need explicit approval. */
const INTERPRETERS = new Set(['sh', 'bash', 'zsh', 'fish', 'dash', 'ksh', 'csh', 'tcsh', 'pwsh', 'powershell', 'cmd', 'eval', 'exec', 'xargs']);
const ESCALATION = new Set(['sudo', 'doas', 'su']);
const ALWAYS_RISKY = new Set([
  'dd', 'mkfs', 'shutdown', 'reboot', 'halt', 'chown', 'nc', 'ncat', 'netcat', 'scp', 'ssh', 'rsync', 'ftp', 'sftp', 'telnet', 'crontab', 'launchctl', 'systemctl',
  // Infrastructure and data clients: one command can change cloud state or a database (audit T5).
  'terraform', 'tofu', 'pulumi', 'kubectl', 'helm', 'docker', 'podman', 'psql', 'mysql', 'mongosh', 'redis-cli', 'aws', 'gcloud', 'az', 'ln',
]);
/** gh subcommands that change remote state or credentials; read-only ones (pr view, run list) stay ungated. */
const GH_RISKY = new Set(['api', 'auth', 'secret', 'release', 'repo', 'workflow', 'gist', 'ssh-key', 'gpg-key', 'codespace', 'extension', 'alias']);
/** HTTP clients: a request that changes state, forges a browser header or carries cookies could approve its own calls. */
const HTTP_CLIENTS = new Set(['curl', 'wget', 'http', 'https', 'xh']);
const HTTP_WRITE_METHOD = /^(POST|PUT|PATCH|DELETE)$/i;
const SAFE_METHOD = /^(GET|HEAD)$/i;
/** Headers a browser sets and the approval check relies on (lib/security/approvalAuthority.ts). */
const FORGEABLE_HEADER = /^(sec-fetch-|origin:|cookie:|authorization:|referer:|x-codoptic-token)/i;
const INSTALL_VERBS: Record<string, Set<string>> = {
  npm: new Set(['install', 'i', 'add', 'ci', 'uninstall', 'remove', 'rm', 'un', 'publish', 'link', 'update', 'up']),
  pnpm: new Set(['add', 'install', 'i', 'remove', 'rm', 'publish', 'update', 'up', 'link', 'dlx', 'exec']),
  yarn: new Set(['add', 'install', 'remove', 'publish', 'upgrade', 'link', 'dlx']),
  bun: new Set(['add', 'install', 'i', 'remove', 'rm', 'publish', 'update', 'link', 'x']),
  pip: new Set(['install', 'uninstall', 'download']),
  pip3: new Set(['install', 'uninstall', 'download']),
  uv: new Set(['add', 'remove', 'pip', 'tool']),
  poetry: new Set(['add', 'remove', 'install', 'publish']),
  gem: new Set(['install', 'uninstall', 'push']),
  cargo: new Set(['install', 'uninstall', 'publish', 'add', 'remove']),
  go: new Set(['install', 'get']),
  brew: new Set(['install', 'uninstall', 'upgrade', 'reinstall', 'tap']),
};
/** Runners that execute local binaries (npx tsc) but download packages when told to. */
const RUNNERS = new Set(['npx', 'bunx', 'pnpx']);
const GIT_RISKY = new Set(['push', 'clean', 'filter-branch', 'filter-repo', 'update-ref', 'gc', 'prune', 'remote', 'config', 'submodule']);

function baseName(cmd: string): string {
  const last = cmd.trim().split(/[\\/]/).pop() ?? '';
  return last.toLowerCase().replace(/\.exe$/, '');
}

function hasFlag(args: string[], short: string, long?: string): boolean {
  return args.some((arg) => (arg.startsWith('-') && !arg.startsWith('--') && arg.slice(1).includes(short)) || (long ? arg === long || arg.startsWith(`${long}=`) : false));
}

const carriesInlineCode = (args: string[]): boolean => args.some((arg) => arg === '--eval' || arg === '--print' || /^-[a-zA-Z]*[cepr]/.test(arg));

/** True when the only thing risky about a command is that its code is written on the line (`node -e "..."`). `perl -i` edits files in place, so it is not. */
export function isOnlyInlineCode(command: TerminalCommand): boolean {
  const name = baseName(command.command);
  if (!/^(python[0-9.]*|node|ruby|perl|php)$/.test(name) || !carriesInlineCode(command.args)) return false;
  if (name === 'perl' && command.args.some((arg) => /^-[a-zA-Z]*i/.test(arg))) return false;
  return !isRiskyTerminalCommand(command);
}

/**
 * Root Cause vs Logic (H6): gating was one regex over the joined command, so `rm -fr`, `rm -r -f`,
 * `git -C . push`, `pnpm i`, `bash -c "…"` and `sudo …` all ran without approval. Commands are now
 * judged on argv: interpreters, privilege changes, recursive or forced deletes, installs and
 * publishes, history-rewriting git verbs and network uploads always need explicit approval.
 */
/** Whether the text a package script runs is risky by the same patterns, so a script is not trusted by its name. */
export function isRiskyScriptText(text: string): boolean {
  return RISKY_COMMAND_PATTERN.test(text) || CIRCUIT_BREAKER_PATTERN.test(text) || /\bdrop\s+(database|table|schema)\b/i.test(text);
}

export function isRiskyTerminalCommand(command: TerminalCommand, opts: { modelIssued?: boolean } = {}): boolean {
  const joined = [command.command, ...command.args].join(' ');
  if (RISKY_COMMAND_PATTERN.test(joined) || /\bdrop\s+(database|table|schema)\b/i.test(joined)) return true;
  // The per-launch API token, its folder and the approval cookie: a model-issued command must not reach them (audit API-H1).
  if (referencesTokenLocation(joined)) return true;
  const name = baseName(command.command);
  const args = command.args;
  if (ESCALATION.has(name) || ALWAYS_RISKY.has(name)) return true;
  // A model-written command line can hide anything inside a shell or an inline script, so those
  // need approval. Project validation commands (package.json scripts) legitimately use `node -e`.
  if (opts.modelIssued) {
    if (INTERPRETERS.has(name)) return true;
    // Inline code also comes in clusters (`perl -pe`, `ruby -ne`), and `perl -i` edits files in place
    // (audit TM-11): an exact-match list let those through unasked.
    if (/^(python[0-9.]*|node|deno|ruby|perl|php)$/.test(name)) {
      if (carriesInlineCode(args)) return true;
      if (name === 'perl' && args.some((arg) => /^-[a-zA-Z]*i/.test(arg))) return true;
    }
  }
  if (name === 'rm' || name === 'rmdir' || name === 'unlink') {
    if (hasFlag(args, 'r', '--recursive') || hasFlag(args, 'R') || hasFlag(args, 'f', '--force')) return true;
    if (args.some((arg) => !arg.startsWith('-') && (arg.startsWith('/') || arg.startsWith('~') || arg.includes('..') || arg === '*' || arg === '.'))) return true;
  }
  if ((name === 'chmod' || name === 'chgrp') && (hasFlag(args, 'R', '--recursive') || args.some((arg) => arg.startsWith('/')))) return true;
  if (name === 'find' && args.some((arg) => arg === '-delete' || arg === '-exec' || arg === '-execdir' || arg === '-ok' || arg === '-okdir')) return true;
  if (name === 'gh') {
    const sub = args.find((arg) => !arg.startsWith('-'))?.toLowerCase() ?? '';
    if (GH_RISKY.has(sub)) return true;
    if ((sub === 'pr' || sub === 'issue') && args.some((arg) => ['merge', 'close', 'delete', 'lock', 'transfer'].includes(arg.toLowerCase()))) return true;
  }
  if (name === 'git') {
    // Skip global options (-C <dir>, -c k=v, --git-dir=…) to find the real subcommand.
    let index = 0;
    while (index < args.length && args[index]!.startsWith('-')) index += args[index] === '-C' || args[index] === '-c' ? 2 : 1;
    const sub = args[index]?.toLowerCase() ?? '';
    const rest = args.slice(index + 1);
    // "-c key=value" can set core.fsmonitor or diff.external, which run a program on status and diff.
    if (args.slice(0, index).some((arg) => arg === '-c' || arg.startsWith('--config-env') || arg.startsWith('--exec-path'))) return true;
    if (GIT_RISKY.has(sub)) return true;
    if (sub === 'reset' && rest.includes('--hard')) return true;
    // checkout and restore overwrite working-tree edits; switch can too. Each asks.
    if (sub === 'checkout' || sub === 'restore' || sub === 'switch') return true;
    if (sub === 'branch' && (hasFlag(rest, 'D') || rest.includes('--delete'))) return true;
    if (sub === 'stash' && (rest[0] === 'drop' || rest[0] === 'clear')) return true;
    if (sub === 'rebase' || sub === 'tag' && hasFlag(rest, 'd')) return true;
  }
  if ((RUNNERS.has(name) || ((name === 'npm' || name === 'bun') && (args[0] === 'exec' || args[0] === 'x'))) &&
    args.some((arg) => arg === '-y' || arg === '--yes' || arg === '-p' || arg.startsWith('--package'))) return true;
  const verbs = INSTALL_VERBS[name];
  if (verbs) {
    const verb = args.find((arg) => !arg.startsWith('-'))?.toLowerCase() ?? '';
    if (verbs.has(verb) || (name === 'yarn' && !verb)) return true;
  }
  if (HTTP_CLIENTS.has(name) && isStateChangingOrForgedHttpCall(name, args)) return true;
  return false;
}

/**
 * A read with curl stays allowed (the agent checks its own dev server). A write, a method other than GET or HEAD,
 * a body, a cookie or config file, or a header that stands in for the browser's (Sec-Fetch-*, Origin, Cookie) can
 * reach the approval endpoints, so it asks (audit API-H1: `--request POST`, `-XPOST` and `-H Sec-Fetch-Site` all passed).
 */
function isStateChangingOrForgedHttpCall(name: string, args: string[]): boolean {
  const clean = args.map((arg) => arg.replace(/^["']+|["']+$/g, ''));
  // Body and upload flags, including clusters such as -sd, -sT, and -sF.
  if (clean.some((arg) => /^--(data|form|json|upload-file|post-file|post-data|data-binary|data-raw|data-urlencode|body)/i.test(arg) || (!arg.startsWith('--') && /^-[A-Za-z]*[dFTK]/.test(arg)))) return true;
  // Cookie jars and config files can hold anything; they need an explicit ask (-K is covered above).
  if (clean.some((arg) => (!arg.startsWith('--') && /^-[A-Za-z]*[bc]/.test(arg)) || /^--(cookie|cookie-jar|config)/.test(arg))) return true;
  if (clean.some((arg) => FORGEABLE_HEADER.test(arg.replace(/^(-H|--header=?)/i, '')))) return true;
  if (name === 'curl' || name === 'wget') {
    for (let i = 0; i < clean.length; i += 1) {
      const arg = clean[i]!;
      if (/^--(request|method)=/.test(arg) && !SAFE_METHOD.test(arg.slice(arg.indexOf('=') + 1))) return true;
      if ((arg === '--request' || arg === '--method') && !SAFE_METHOD.test(clean[i + 1] ?? '')) return true;
      if (!arg.startsWith('--') && /^-[A-Za-z]*X/.test(arg)) {
        const rest = arg.slice(arg.indexOf('X') + 1);
        if (rest ? !SAFE_METHOD.test(rest) : !SAFE_METHOD.test(clean[i + 1] ?? '')) return true;
      }
    }
    return false;
  }
  // httpie and xh take the method as a plain word: `http POST host/path`.
  return clean.some((arg) => HTTP_WRITE_METHOD.test(arg));
}

/** Programs whose whole purpose is running another command line; used to explain gating. */
export function isShellInterpreter(commandName: string): boolean {
  return INTERPRETERS.has(baseName(commandName));
}

export function isCircuitBreakerTerminalCommand(command: TerminalCommand): boolean {
  return CIRCUIT_BREAKER_PATTERN.test([command.command, ...command.args].join(' '));
}

export function redactTerminalOutput(output: string): string {
  return redactSecretText(output);
}

export function formatCommand(command: TerminalCommand): string {
  return [command.command, ...command.args].join(' ');
}

/** Branches a forced push must never rewrite or delete. */
const DEFAULT_BRANCH_NAMES = new Set(['main', 'master']);

/**
 * A forced or deleting push. `deny` is refused at every autonomy level, including full access: it rewrites or deletes the
 * default branch, or it cannot name the branch, so it could be the default one. `ask` is a forced push to another named
 * branch (`--force-with-lease` is the usual one), which needs the person's approval. Null when the push is not forced.
 * `gitArgs` is what follows `git`. Aliases set with `git -c alias.x=...` are read here too, so `git -c alias.p=push p -f` is judged as a push.
 */
export function forcedPushVerdict(gitArgs: string[], depth = 0): { verdict: 'deny' | 'ask'; reason: string } | null {
  const aliases = new Map<string, string>();
  let index = 0;
  while (index < gitArgs.length && gitArgs[index]!.startsWith('-')) {
    const flag = gitArgs[index]!;
    if (flag === '-c') {
      const alias = /^alias\.([^=]+)=([\s\S]*)$/i.exec(gitArgs[index + 1] ?? '');
      if (alias) aliases.set(alias[1]!.toLowerCase(), alias[2]!);
      index += 2;
    } else index += flag === '-C' ? 2 : 1;
  }
  const sub = (gitArgs[index] ?? '').toLowerCase();
  const rest = gitArgs.slice(index + 1);
  const alias = aliases.get(sub);
  if (alias !== undefined && depth === 0) return forcedPushVerdict([...alias.trim().split(/\s+/), ...rest], 1);
  if (sub !== 'push') return null;

  let force = false;
  let deleting = false;
  let mirror = false;
  let endOfOptions = false;
  const positional: string[] = [];
  for (const arg of rest) {
    if (!endOfOptions && arg === '--') endOfOptions = true;
    else if (!endOfOptions && arg.startsWith('--')) {
      if (/^--force(-with-lease|-if-includes)?(=|$)/.test(arg)) force = true;
      else if (arg === '--mirror') mirror = true;
      else if (arg === '--delete') deleting = true;
    } else if (!endOfOptions && arg.startsWith('-') && arg.length > 1) {
      if (arg.slice(1).includes('f')) force = true;
      if (arg.slice(1).includes('d')) deleting = true;
    } else positional.push(arg);
  }
  if (mirror) return { verdict: 'deny', reason: 'git push --mirror rewrites every branch, including the default branch' };

  const refspecs = positional.slice(1);
  if (!refspecs.length) {
    // No branch named: the push goes to whichever branch is checked out, which could be the default one.
    return force || deleting ? { verdict: 'deny', reason: 'a forced push names no branch, so it could rewrite the default branch: name the branch' } : null;
  }
  let result: { verdict: 'deny' | 'ask'; reason: string } | null = null;
  for (const refspec of refspecs) {
    const plus = refspec.startsWith('+');
    const body = plus ? refspec.slice(1) : refspec;
    const colon = body.indexOf(':');
    const source = colon >= 0 ? body.slice(0, colon) : body;
    const destination = colon >= 0 ? body.slice(colon + 1) : '';
    const isDelete = colon >= 0 && source === '';
    if (!(plus || force || deleting || isDelete)) continue;
    const target = (destination || source).replace(/^refs\/heads\//, '');
    const name = target.toLowerCase();
    if (!target || (name === 'head' && !destination)) {
      result = { verdict: 'deny', reason: `a forced push of ${refspec} names no branch, so it could rewrite the default branch: name the branch` };
    } else if (DEFAULT_BRANCH_NAMES.has(name)) {
      result = { verdict: 'deny', reason: `a forced push or delete of ${target}, the default branch, is refused` };
    } else if (!result) {
      result = { verdict: 'ask', reason: `a forced push of ${target} rewrites history on that branch` };
    }
    if (result?.verdict === 'deny') return result;
  }
  return result;
}
