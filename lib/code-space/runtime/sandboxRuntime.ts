import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildBwrapArgs, buildLandlockInvocation, linuxSandboxKind, resetLinuxSandboxProbe, type LinuxSandboxKind } from './sandboxLinux';
import { ownPorts } from '@/lib/security/ownServer';
import { terminalApprovalFile } from '@/lib/security/terminalApproval';
import { quoted, spellings, TOOL_BIN_DENY, writableFolders, linkedGit, makeNeededCaches } from './sandboxPaths';
import { configuredStateDirs, ownCopyOf } from './stateFolders';

/**
 * The shell sandbox (parity audit, Codex and Claude Code; decided with the user).
 *
 * On macOS every command the agent runs goes through Seatbelt. Writes are limited to the project folder, temporary
 * folders and the usual tool caches; reads and the network stay open, so installs, tests and git keep working, except
 * for Codoptic's own port, where a command could approve itself (macOS only: bubblewrap cannot block one port). Git's
 * hooks and config are read-only, because a hook is code that runs later outside the sandbox. Linux uses bubblewrap,
 * or Landlock when bubblewrap is missing, and says which is on. A command the sandbox stops is reported as SANDBOX_DENIED and the agent may ask to run it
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

export function sandboxStatus(
  env: Record<string, string | undefined> = process.env,
  platform: NodeJS.Platform = process.platform,
  linuxKind: () => LinuxSandboxKind | null = linuxSandboxKind,
): SandboxStatus {
  const mode = requestedSandboxMode(env);
  if (mode === 'off') {
    return { active: false, mode, platform, summary: 'Shell sandbox: off. Commands run with your own permissions.' };
  }
  if (platform === 'linux') {
    const kind = linuxKind();
    if (!kind) {
      return {
        active: false,
        mode,
        platform,
        summary: 'Shell sandbox: not running. Neither bubblewrap nor Landlock is available here, so commands run without a sandbox with your own permissions, and risky ones still ask first. Install bubblewrap (the bwrap package) to turn it on.',
      };
    }
    const network = mode === 'strict' ? ' and have no network' : '';
    return {
      active: true,
      mode,
      platform,
      summary:
        kind === 'bwrap'
          ? `Shell sandbox: on (Linux bubblewrap). Commands can write only in the project, temporary folders and tool caches${network}. Git hooks and config are read-only.`
          : `Shell sandbox: on (Linux Landlock, because bubblewrap is not installed). Commands can write only in the project, temporary folders and tool caches${network}. Landlock cannot make single files read-only, so git hooks and instruction files are protected by the approval rules only. Install bubblewrap for full protection.`,
    };
  }
  if (platform !== 'darwin') {
    return { active: false, mode, platform, summary: 'Shell sandbox: not available on this system yet. Commands run with your own permissions, and risky ones still ask first.' };
  }
  if (!seatbeltWorks()) {
    return { active: false, mode, platform, summary: 'Shell sandbox: could not start here (Seatbelt is unavailable, for example inside another sandbox). Commands run with your own permissions.' };
  }
  return {
    active: true,
    mode,
    platform,
    summary:
      mode === 'strict'
        ? 'Shell sandbox: on (macOS Seatbelt). Commands can write only in the project, temporary folders and tool caches, and have no network.'
        : 'Shell sandbox: on (macOS Seatbelt). Commands can write only in the project, temporary folders and tool caches. Git hooks and config are read-only.',
  };
}

export function sandboxEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return sandboxStatus(env).active;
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
  /** The state folder when CODOPTIC_STATE_DIR moves it. Denied for writes by every command, as ~/.codoptic is. */
  stateDirs?: string[];
  /**
   * Nothing in the project can be written, whatever the command does: for a reviewer that runs tests and checks without
   * changing the work it reviews. Temporary folders and tool caches stay writable.
   */
  readOnlyProject?: boolean;
  /**
   * With no network: a folder whose sockets may still be used, so a command can start a server and call it (independentTests/ports.ts).
   * Nothing that listens elsewhere on this computer, such as a database, can be reached through it. Linux has a loopback of its own there.
   */
  sockets?: string;
}

/**
 * What a test run or type check writes beside the work it checks, none of it source: Vite's bundled copy of its config and
 * its caches, and TypeScript's build cache. In re-bench cmp6-end the writer helpers, whose shell holds the project
 * read-only, got EPERM from vitest and TS5033 from tsc, and spent their turns writing configs in /tmp to get round it.
 */
const SCRATCH_WRITES = [
  '(.*/)?node_modules/\\.(vite|vite-temp|cache)(/|$)',
  // Older Vite writes the copy beside the config. Only a copy of its config: any other name could be a source module.
  '(.*/)?(vite|vitest)[^/]*[.]config[.][cm]?[jt]s[.]timestamp-[0-9]+-[0-9a-f]+[.]mjs$',
  '(.*/)?[^/]+\\.tsbuildinfo$',
  '(.*/)?\\.eslintcache$',
];

/** Seatbelt regex for a project-relative pattern, anchored to the project and matching either spelling of its path. */
function projectRegex(roots: string[], tail: string): string {
  // A quote cannot be written inside a #"..." string at all, and one left in stops sandbox-exec from running anything in
  // such a folder, so it is matched as any one character.
  const escapeRoot = (value: string) => value.replace(/[.*+?()[\]{}|^$\\]/g, '\\$&').replace(/"/g, '.');
  return `^(${roots.map(escapeRoot).join('|')})/${tail}`;
}

/** `AGENTS` as `[Aa][Gg][Ee][Nn][Tt][Ss]`: APFS folds case, so agents.md is the same file as AGENTS.md. */
function anyCase(word: string): string {
  return word.replace(/[A-Za-z]/g, (letter) => `[${letter.toUpperCase()}${letter.toLowerCase()}]`);
}

/** The files and folders that hold Codoptic's own trust, rules, approvals and token, and its own port. No command may change or reach them. */
function stateDenials(home: string, stateFiles: string[], root: string, stateDirs: string[] = configuredStateDirs()): string[] {
  const rules: string[] = [];
  // A run with its own copy of the project works inside the state folder: its copy is left out of the denial, so a build or a test can
  // write there as in any project. What is closed inside a project (steering files, git hooks) stays closed in the copy.
  const copy = ownCopyOf(root);
  const closed = (item: string) => (copy
    ? `(deny file-write* (require-all (subpath "${quoted(item)}") ${spellings(copy).map((own) => `(require-not (subpath "${quoted(own)}"))`).join(' ')}))`
    : `(deny file-write* (subpath "${quoted(item)}"))`);
  for (const item of spellings(path.join(home, '.codoptic'))) rules.push(closed(item));
  // A state folder set elsewhere (CODOPTIC_STATE_DIR) holds the same trust, approvals and improve-loop measures, so it is denied too.
  for (const dir of stateDirs) for (const item of spellings(dir)) rules.push(closed(item));
  for (const file of stateFiles) for (const item of spellings(file)) rules.push(`(deny file-write* (literal "${quoted(item)}"))`);
  // The secret that lets a terminal or editor approve (V4 point 1): the shell may not read it, and it must not reach the port either.
  // It may not write it either (a command that plants its own secret would turn the switch on), nor move the file or any folder
  // above it: a moved file has another path, which the read rule does not name. Measured with sandbox-exec, 1 Jan 2027.
  for (const item of spellings(terminalApprovalFile())) {
    rules.push(`(deny file-read* (literal "${quoted(item)}"))`, `(deny file-write* (literal "${quoted(item)}"))`);
    for (let dir = path.dirname(item); dir !== path.dirname(dir); dir = path.dirname(dir)) rules.push(`(deny file-write-unlink (literal "${quoted(dir)}"))`);
  }
  // The per-launch token and the approval cookies live in a .codoptic-cache folder wherever the server runs.
  rules.push('(deny file-write* (regex #"/\\.codoptic-cache(/|$)"))');
  // Codoptic itself: a page load there gives out the approval cookie (ownServer.ts). Other local ports stay open. The port is
  // denied at every address, because "localhost" let [::ffff:127.0.0.1] through (measured 26 Dec 2026).
  for (const port of ownPorts()) rules.push(`(deny network-outbound (remote ip "*:${port}"))`);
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
  const stateDirs = input.stateDirs ?? configuredStateDirs();
  if (input.minimal) return ['(version 1)', '(allow default)', ...(input.network ? [] : ['(deny network*)']), ...stateDenials(home, stateFiles, input.root, stateDirs)].join('');
  const writable = writableFolders(input.root, home, input.tmp ?? [os.tmpdir(), '/tmp', '/private/tmp', '/var/folders', '/private/var/folders'], existsSync);
  const sockets = input.sockets && !input.network ? spellings(input.sockets).flatMap((dir) => [`(allow network-bind network-inbound (local unix-socket (subpath "${quoted(dir)}")))`, `(allow network-outbound (remote unix-socket (subpath "${quoted(dir)}")))`]) : [];
  const rules = ['(version 1)', '(allow default)', ...(input.network ? [] : ['(deny network*)']), ...sockets, '(deny file-write*)'];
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
  // In a worktree the same places are in the main repository. `packed-refs` is replaced when a branch is deleted.
  const linked = linkedGit(input.root);
  if (linked) {
    const common = path.dirname(linked.closed.at(-1)!);
    for (const item of spellings(common)) for (const name of ['packed-refs', 'packed-refs.lock', 'packed-refs.new']) rules.push(`(allow file-write* (literal "${quoted(path.join(item, name))}"))`);
    for (const file of linked.closed) for (const item of spellings(file)) rules.push(`(deny file-write* (subpath "${quoted(item)}"))`);
  }
  // A repository inside the project (a clone, a submodule, a template) keeps its hooks read-only too, whatever --template
  // says (QA3-08). Its config is left alone: `git clone` has to write it.
  if (input.protectProject) rules.push(`(deny file-write* (regex #"${projectRegex(roots, '(.*/)?\\.git/hooks(/|$)')}"))`);
  // Last, so no allowance above (node_modules, a temporary folder the project sits in) reopens it.
  if (input.readOnlyProject) {
    for (const closed of [...roots, ...(linked?.writable ?? []).flatMap((dir) => spellings(dir))]) rules.push(`(deny file-write* (subpath "${quoted(closed)}"))`);
    // A check has to be able to run: without these, vitest and tsc die before the first test (see SCRATCH_WRITES).
    for (const tail of SCRATCH_WRITES) rules.push(`(allow file-write* (regex #"${projectRegex(roots, tail)}"))`);
  }
  rules.push(...stateDenials(home, stateFiles, input.root, stateDirs));
  return rules.join('');
}

export function wrapSandboxedCommand(
  command: string,
  args: string[],
  root: string,
  options: { disabled?: boolean; protectProject?: boolean; readOnlyProject?: boolean; offline?: boolean; sockets?: string } = {},
): { command: string; args: string[] } {
  const status = sandboxStatus();
  const caches = () => makeNeededCaches(os.homedir(), root, [command, ...args].join(' '));
  if (options.readOnlyProject) {
    // Never run unconfined: the caller offered this shell only because the project could be held read-only.
    if (!readOnlyShellAvailable()) return { command: 'sh', args: ['-c', 'echo "The read-only sandbox is not available here, so nothing ran." >&2; exit 126'] };
    const extra = { protectProject: true, readOnlyProject: true };
    caches();
    if (process.platform === 'linux') return linuxInvocation(command, args, root, false, extra);
    return sandboxInvocation(command, args, root, false, extra);
  }
  if (options.offline && !readOnlyShellAvailable()) return { command: 'sh', args: ['-c', 'echo "The sandbox cannot turn the network off here, so nothing ran." >&2; exit 126'] };
  if (!status.active) return { command, args };
  caches();
  const network = status.mode !== 'strict' && !options.offline;
  // `disabled` is an approved escalation. It leaves the sandbox's confinement but keeps Codoptic's own state denials (X-02).
  const extra = { minimal: options.disabled === true, protectProject: options.protectProject ?? true };
  if (process.platform === 'linux') return linuxInvocation(command, args, root, network, extra);
  return sandboxInvocation(command, args, root, network, { ...extra, ...(options.sockets ? { sockets: options.sockets } : {}) });
}

/**
 * Whether a command can run with the whole project held read-only by the operating system: Seatbelt on macOS, bubblewrap
 * on Linux. Landlock cannot deny a folder inside one it allows (the project may sit in a temporary folder), so not there.
 */
export function readOnlyShellAvailable(
  env: Record<string, string | undefined> = process.env,
  platform: NodeJS.Platform = process.platform,
  linuxKind: () => LinuxSandboxKind | null = linuxSandboxKind,
): boolean {
  const status = sandboxStatus(env, platform, linuxKind);
  if (!status.active) return false;
  return platform === 'darwin' || (platform === 'linux' && linuxKind() === 'bwrap');
}

/** The Linux command line for one command: bubblewrap, or Landlock where bubblewrap is not installed. */
export function linuxInvocation(
  command: string,
  args: string[],
  root: string,
  network: boolean,
  extra: { home?: string; protectProject?: boolean; minimal?: boolean; readOnlyProject?: boolean } = {},
  kind: LinuxSandboxKind | null = linuxSandboxKind(),
): { command: string; args: string[] } {
  if (!kind) return { command, args };
  const noRepository = !existsSync(path.join(root, '.git')) || extra.protectProject === true;
  const inner = noRepository && !extra.minimal ? { command: 'env', args: [`GIT_TEMPLATE_DIR=${emptyGitTemplate()}`, command, ...args] } : { command, args };
  const input = { root, network, ...extra, stateFiles: configuredStateFiles(), stateDirs: configuredStateDirs() };
  // Landlock cannot hold a single file read-only, so an escalated command (which must keep the state files read-only) uses bubblewrap
  // or, where there is none, runs unconfined with the approval rules as its only guard.
  if (kind === 'landlock') {
    if (extra.readOnlyProject) return { command: 'sh', args: ['-c', 'echo "The read-only sandbox needs bubblewrap, so nothing ran." >&2; exit 126'] };
    return extra.minimal ? { command, args } : buildLandlockInvocation(input, inner.command, inner.args);
  }
  return { command: 'bwrap', args: buildBwrapArgs(input, inner.command, inner.args) };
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
export function resetSandboxProbes(): void {
  resetSandboxProbe();
  resetLinuxSandboxProbe();
}

export function sandboxInvocation(
  command: string,
  args: string[],
  root: string,
  network: boolean,
  extra: { home?: string; protectProject?: boolean; minimal?: boolean; readOnlyProject?: boolean; sockets?: string } = {},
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

/**
 * Whether a command's result is a sandbox denial the agent should be told how to escalate. A failed command only needs the loose match;
 * a line that exited 0 (a trailing `; echo done` hides the failure) needs a real denial line, so prose that mentions the word is not one.
 */
export function sandboxDeniedOutput(status: string, output: string): boolean {
  if (status === 'failed') return looksSandboxDenied(output);
  if (status !== 'passed') return false;
  return /^[^\n]*: (?:Operation not permitted|EPERM)\s*$/m.test(output);
}
