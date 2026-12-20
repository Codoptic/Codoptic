import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * The shell sandbox (parity audit, Codex and Claude Code; decided with the user).
 *
 * On macOS every command the agent runs goes through Seatbelt. Writes are limited to the project folder, temporary
 * folders and the usual tool caches; reads and the network stay open, so installs, tests and git keep working. Git's
 * hooks and config are read-only, because a hook is code that runs later outside the sandbox. Linux has no sandbox
 * yet and says so. A command the sandbox stops is reported as SANDBOX_DENIED and the agent may ask to run it
 * outside the sandbox, which needs an approval below full access.
 *
 * CODE_SPACE_SANDBOX: unset or "on" = on (macOS); "off" or "0" = off; "strict" or "1" = on and the network is blocked too.
 * Under the test runner the default is off, so only tests that ask for it use it.
 */
export type SandboxDenial = 'network' | 'path' | 'syscall';
export type SandboxMode = 'on' | 'strict' | 'off';

export function classifySandboxError(message: string): SandboxDenial | null {
  if (/EPERM|EACCES|sandbox|seatbelt|landlock/i.test(message)) return 'syscall';
  if (/ENETUNREACH|ECONNREFUSED|network off|CONNECT 403/i.test(message)) return 'network';
  if (/outside workspace|path guard/i.test(message)) return 'path';
  return null;
}

export function formatSandboxDenied(kind: SandboxDenial, detail: string): string {
  return `SANDBOX_DENIED [${kind}]: ${detail}. Request elevated approval if this command is required.`;
}

/** What the setting asks for, before the machine is checked. */
export function requestedSandboxMode(env: Record<string, string | undefined> = process.env): SandboxMode {
  const value = (env.CODE_SPACE_SANDBOX ?? '').trim().toLowerCase();
  if (value === 'off' || value === '0' || value === 'false') return 'off';
  if (value === 'strict' || value === '1') return 'strict';
  if (value === 'on' || value === 'true') return 'on';
  // Unset: on, except under the test runner.
  return env.VITEST ? 'off' : 'on';
}

let probed: boolean | undefined;

/** True when sandbox-exec exists and can start a process here. It cannot inside another sandbox. */
export function seatbeltWorks(): boolean {
  if (probed !== undefined) return probed;
  if (process.platform !== 'darwin') return (probed = false);
  try {
    const result = spawnSync('sandbox-exec', ['-p', '(version 1)(allow default)', '/usr/bin/true'], { stdio: 'ignore', timeout: 5_000 });
    probed = result.status === 0;
  } catch {
    probed = false;
  }
  return probed;
}

/** For tests: forget the probe result. */
export function resetSandboxProbe(): void {
  probed = undefined;
}

export interface SandboxStatus {
  /** The sandbox is actually applied to commands now. */
  active: boolean;
  mode: SandboxMode;
  platform: NodeJS.Platform;
  /** One sentence for the person using the app. */
  summary: string;
}

export function sandboxStatus(env: Record<string, string | undefined> = process.env): SandboxStatus {
  const mode = requestedSandboxMode(env);
  if (mode === 'off') {
    return { active: false, mode, platform: process.platform, summary: 'Shell sandbox: off. Commands run with your own permissions.' };
  }
  if (process.platform !== 'darwin') {
    return { active: false, mode, platform: process.platform, summary: 'Shell sandbox: not available on this system yet. Commands run with your own permissions, and risky ones still ask first.' };
  }
  if (!seatbeltWorks()) {
    return { active: false, mode, platform: process.platform, summary: 'Shell sandbox: could not start here (Seatbelt is unavailable, for example inside another sandbox). Commands run with your own permissions.' };
  }
  return {
    active: true,
    mode,
    platform: process.platform,
    summary:
      mode === 'strict'
        ? 'Shell sandbox: on (macOS Seatbelt). Commands can write only in the project, temporary folders and tool caches, and have no network.'
        : 'Shell sandbox: on (macOS Seatbelt). Commands can write only in the project, temporary folders and tool caches. Git hooks and config are read-only.',
  };
}

export function sandboxEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return sandboxStatus(env).active;
}

/**
 * Folders tools write to as a matter of course. Only those that exist are listed. Only cache and registry folders: a
 * folder whose files a later, unsandboxed run would execute (a bin or shim folder, a toolchain) is not here, because a
 * binary written there from inside the sandbox would persist and run outside it (QA F1).
 */
const TOOL_CACHES = [
  '.npm/_cacache', '.npm/_logs', '.yarn/berry', '.yarn/cache', '.pnpm-store', 'Library/pnpm/store', '.bun/install/cache', '.deno/deps', '.deno/gen',
  '.cargo/registry', '.cargo/git', '.gradle', '.m2/repository', '.nuget/packages', '.node-gyp', '.cache', 'go/pkg', 'Library/Caches', 'Library/Logs',
  '.config/configstore', '.local/state',
];

/**
 * Folders that hold programs and shims. Denied after the allowances (the last matching rule wins), so nothing above can
 * reopen them, and denied whether or not they exist yet.
 */
const TOOL_BIN_DENY = [
  // Files a later, unsandboxed run executes without being asked: Gradle runs every init script at the start of a build, and
  // pre-commit runs the hook repositories it caches (QA2-04). Their parent folders stay writable for the caches next to them.
  '.gradle/init.d', '.gradle/init.gradle', '.gradle/init.gradle.kts', '.gradle/gradle.properties', '.cache/pre-commit',
  // A browser a later run would start outside the sandbox (QA3-09).
  '.cache/puppeteer',
  '.cargo/bin', '.rustup/toolchains', '.local/bin', '.deno/bin', '.bun/bin', 'go/bin', '.yarn/bin', 'Library/pnpm/bin', '.npm-global', '.pyenv/shims', '.rbenv/shims', '.nodenv/shims', '.asdf/shims', '.volta/bin',
];

function quoted(value: string): string {
  // The value sits inside a profile string; a quote or backslash must not end it.
  return value.replace(/[\\"]/g, (char) => `\\${char}`);
}

function real(dir: string): string {
  try {
    return realpathSync(dir);
  } catch {
    return dir;
  }
}

/** Every spelling of a path the profile must know: Seatbelt matches the resolved path, not a symlink to it. */
function spellings(dir: string): string[] {
  return [...new Set([dir, real(dir)])];
}

export interface ProfileInput {
  root: string;
  home?: string;
  tmp?: string[];
  network: boolean;
  /**
   * Below full access the project's own steering files are read-only too: instruction files, MCP and hook config, git hooks
   * and config at any depth. The user chose "never ask" at full access, so there those files are writable (the git hooks
   * and the root config stay denied, as before, because they run later outside any sandbox).
   */
  protectProject?: boolean;
  /** An escalated command: nothing is confined except Codoptic's own state (trust, rules, approvals, token). */
  minimal?: boolean;
  /** Trust, token and similar files when the environment moves them outside ~/.codoptic. */
  stateFiles?: string[];
}

/** Seatbelt regex for a project-relative pattern, anchored to the project and matching either spelling of its path. */
function projectRegex(roots: string[], tail: string): string {
  const escapeRoot = (value: string) => value.replace(/[.*+?()[\]{}|^$\\]/g, '\\$&');
  return `^(${roots.map(escapeRoot).join('|')})/${tail}`;
}

/** `AGENTS` as `[Aa][Gg][Ee][Nn][Tt][Ss]`: APFS folds case, so agents.md is the same file as AGENTS.md. */
function anyCase(word: string): string {
  return word.replace(/[A-Za-z]/g, (letter) => `[${letter.toUpperCase()}${letter.toLowerCase()}]`);
}

/** The files and folders that hold Codoptic's own trust, rules, approvals and token. Nothing a command does may change them. */
function stateDenials(home: string, stateFiles: string[]): string[] {
  const rules: string[] = [];
  for (const item of spellings(path.join(home, '.codoptic'))) rules.push(`(deny file-write* (subpath "${quoted(item)}"))`);
  for (const file of stateFiles) for (const item of spellings(file)) rules.push(`(deny file-write* (literal "${quoted(item)}"))`);
  // The per-launch token and the approval cookies live in a .codoptic-cache folder wherever the server runs.
  rules.push('(deny file-write* (regex #"/\\.codoptic-cache(/|$)"))');
  return rules;
}

/** Where Codoptic keeps its trust and token files when the environment moves them. */
function configuredStateFiles(): string[] {
  return [process.env.CODOPTIC_TRUST_FILE, process.env.CODOPTIC_API_TOKEN_FILE, process.env.CODOPTIC_RULES_FILE].filter((value): value is string => Boolean(value));
}

/** Last matching rule wins in a Seatbelt profile, so the denials of protected paths come after the allowances. */
export function buildSeatbeltProfile(input: ProfileInput): string {
  const home = input.home ?? os.homedir();
  const stateFiles = input.stateFiles ?? configuredStateFiles();
  if (input.minimal) return ['(version 1)', '(allow default)', ...(input.network ? [] : ['(deny network*)']), ...stateDenials(home, stateFiles)].join('');
  const writable = new Set<string>();
  for (const dir of [input.root, ...(input.tmp ?? [os.tmpdir(), '/tmp', '/private/tmp', '/var/folders', '/private/var/folders']), '/dev']) {
    for (const item of spellings(dir)) writable.add(item);
  }
  for (const cache of TOOL_CACHES) {
    const full = path.join(home, cache);
    if (existsSync(full)) for (const item of spellings(full)) writable.add(item);
  }
  const rules = ['(version 1)', '(allow default)', ...(input.network ? [] : ['(deny network*)']), '(deny file-write*)'];
  for (const dir of writable) rules.push(`(allow file-write* (subpath "${quoted(dir)}"))`);
  for (const bin of TOOL_BIN_DENY) {
    for (const item of spellings(path.join(home, bin))) rules.push(`(deny file-write* (subpath "${quoted(item)}"))`);
  }
  const roots = spellings(input.root);
  if (input.protectProject) {
    // Instruction files, MCP and hook config: a command cannot write the files that steer the next run, however its
    // arguments are quoted, because the denial is on the path, not on the words (QA pass 3).
    const steering = [
      `(.*/)?(${['AGENTS', 'CLAUDE', 'INSTRUCTIONS', 'PROJECT_RULES'].map(anyCase).join('|')}|${anyCase('AGENTS')}\\.${anyCase('override')})\\.${anyCase('md')}$`,
      `(.*/)?\\.${anyCase('cursor')}/${anyCase('rules')}(/|$)`,
      `(.*/)?\\.${anyCase('codoptic')}(/|$)`,
      `(.*/)?\\.?${anyCase('mcp')}\\.${anyCase('json')}$`,
      `(.*/)?\\.${anyCase('agent')}/${anyCase('hooks')}\\.${anyCase('json')}$`,
    ];
    for (const tail of steering) rules.push(`(deny file-write* (regex #"${projectRegex(roots, tail)}"))`);
    // Packages in node_modules ship files with these names; an install has to keep working. Reopened here, and the git
    // rules below come after it, so a package folder cannot reopen those.
    for (const rootSpelling of roots) rules.push(`(allow file-write* (subpath "${quoted(path.join(rootSpelling, 'node_modules'))}"))`);
  }
  // A hook is code that runs later, outside this sandbox; the config can point git at one. Once the repository exists
  // both are denied by path, whether or not they exist yet, so a command cannot create one that was missing when the
  // profile was built. In a folder with no .git yet nothing is denied, so `git init` still works (QA F4).
  for (const rootSpelling of roots) {
    // The hooks folder is denied before the repository exists too, so one command line cannot run `git init` and then write
    // a hook (QA2-08). The config stays writable until then, because `git init` writes it; the empty template given to
    // `git init` (see sandboxInvocation) is what keeps it from trying to create the hooks folder.
    rules.push(`(deny file-write* (subpath "${quoted(path.join(rootSpelling, '.git', 'hooks'))}"))`);
    if (existsSync(path.join(rootSpelling, '.git'))) rules.push(`(deny file-write* (literal "${quoted(path.join(rootSpelling, '.git', 'config'))}"))`);
  }
  // A repository inside the project (a clone, a submodule, a template) keeps its hooks read-only too, whatever --template
  // says (QA3-08). Its config is left alone: `git clone` has to write it.
  if (input.protectProject) rules.push(`(deny file-write* (regex #"${projectRegex(roots, '(.*/)?\\.git/hooks(/|$)')}"))`);
  rules.push(...stateDenials(home, stateFiles));
  return rules.join('');
}

export function wrapSandboxedCommand(
  command: string,
  args: string[],
  root: string,
  options: { disabled?: boolean; protectProject?: boolean } = {},
): { command: string; args: string[] } {
  const status = sandboxStatus();
  if (!status.active) return { command, args };
  // `disabled` is an approved escalation. It leaves the sandbox's confinement but keeps Codoptic's own state denials (X-02).
  return sandboxInvocation(command, args, root, status.mode !== 'strict', { minimal: options.disabled === true, protectProject: options.protectProject ?? true });
}

/** A folder with nothing in it, outside every folder the sandbox may write, for `git init` to copy its template from. */
function emptyGitTemplate(): string {
  const dir = path.join(os.tmpdir(), 'codoptic-empty-git-template');
  mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * The `sandbox-exec` command line for one command. In a folder with no repository yet, git is given an empty template, so
 * `git init` creates no hooks folder (it would be refused, since the profile denies that path) and the repository is
 * still created.
 */
export function sandboxInvocation(
  command: string,
  args: string[],
  root: string,
  network: boolean,
  extra: { home?: string; protectProject?: boolean; minimal?: boolean } = {},
): { command: string; args: string[] } {
  const profile = buildSeatbeltProfile({ root, network, ...extra });
  // With the project's steering files protected, every command gets the empty template: a repository it makes inside the project
  // (git init sub, git clone) then has no hooks folder to be refused, and no template can put a hook there.
  const noRepository = !existsSync(path.join(root, '.git')) || extra.protectProject === true;
  const prefix = noRepository ? ['env', `GIT_TEMPLATE_DIR=${emptyGitTemplate()}`] : [];
  return { command: 'sandbox-exec', args: ['-p', profile, ...prefix, command, ...args] };
}

/** True when a failed command's output looks like the sandbox stopped a write. */
export function looksSandboxDenied(output: string): boolean {
  return /Operation not permitted|EPERM|sandbox/i.test(output);
}
