import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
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

/** Folders tools write to as a matter of course. Only those that exist are listed. */
const TOOL_CACHES = [
  '.npm', '.cache', '.yarn', '.pnpm-store', '.bun', '.deno', '.cargo', '.rustup', '.gradle', '.m2', '.nuget', '.node-gyp',
  '.local/share', '.local/state', '.config/configstore', 'go', 'Library/Caches', 'Library/pnpm', 'Library/Logs',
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
}

/** Last matching rule wins in a Seatbelt profile, so the denials of protected paths come after the allowances. */
export function buildSeatbeltProfile(input: ProfileInput): string {
  const home = input.home ?? os.homedir();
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
  // A hook is code that runs later, outside this sandbox; the config can point git at one. Only what exists is
  // protected, so `git init` in a fresh folder still works.
  for (const rootSpelling of spellings(input.root)) {
    const hooks = path.join(rootSpelling, '.git', 'hooks');
    const config = path.join(rootSpelling, '.git', 'config');
    if (existsSync(hooks)) rules.push(`(deny file-write* (subpath "${quoted(hooks)}"))`);
    if (existsSync(config)) rules.push(`(deny file-write* (literal "${quoted(config)}"))`);
  }
  return rules.join('');
}

export function wrapSandboxedCommand(
  command: string,
  args: string[],
  root: string,
  options: { disabled?: boolean } = {},
): { command: string; args: string[] } {
  if (options.disabled) return { command, args };
  const status = sandboxStatus();
  if (!status.active) return { command, args };
  const profile = buildSeatbeltProfile({ root, network: status.mode !== 'strict' });
  return { command: 'sandbox-exec', args: ['-p', profile, command, ...args] };
}

/** True when a failed command's output looks like the sandbox stopped a write. */
export function looksSandboxDenied(output: string): boolean {
  return /Operation not permitted|EPERM|sandbox/i.test(output);
}
