/**
 * Command hooks from the repository's .agent/hooks.json (audit H-01, H-02).
 *
 * The file is written by whoever wrote the repository, so it is inert until the user trusts it. Trust is pinned
 * to a digest of hooks.json and of the files each command names (workspaceTrust.ts). The digest is checked again
 * before every command runs, so a script changed after trust does not run (fail closed).
 *
 * Only PreToolUse is run. It is the one event whose result can change what happens: a command that exits 2 blocks
 * the call, and any other failure blocks it too. Stop, PostToolUse and PreCompact hooks are not run; the config
 * still accepts them, so a user's file stays valid if they later add support.
 *
 * The command gets the tool call as JSON on stdin, runs in the project root, and sees a scrubbed environment (no
 * caller variables such as tokens). Its output is shown to the model as data, capped in size.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { canonicalJson } from './pendingToolApproval';
import { isHookTrusted } from './workspaceTrust';
import { safeReadTextFile } from './repoMap';

export const HOOK_EVENTS = ['PreToolUse', 'PostToolUse', 'PreCompact', 'Stop'] as const;
export type UserHookEvent = (typeof HOOK_EVENTS)[number];

export interface UserHookDecision {
  block: boolean;
  reason?: string;
}

export interface HookEntry {
  command: string;
  /** Tool names separated by "|", or "*" / absent for every tool. */
  matcher?: string;
}

export interface PinnedHooks {
  /** Digest of hooks.json and the files its commands name. Empty when the file is invalid. */
  digest: string;
  trusted: boolean;
  /** Number of PreToolUse commands the file declares. */
  count: number;
  /** Why the file was not usable (not JSON, unknown event, bad entry). The hooks are then ignored. */
  problem?: string;
}

export interface UserHooksConfig {
  hooks?: Partial<Record<UserHookEvent, HookEntry[]>>;
  pinned?: PinnedHooks;
}

/**
 * The events the file declares that this version does not run. They are reported to the user at the start of a run,
 * so a configured guard that never runs is visible, not silent (audit H-01).
 */
export function unrunHookEvents(config: UserHooksConfig): UserHookEvent[] {
  return HOOK_EVENTS.filter((event) => event !== 'PreToolUse' && (config.hooks?.[event]?.length ?? 0) > 0);
}

/** Timeout for one hook command. A command that runs longer is killed and blocks the call. */
export const HOOK_TIMEOUT_MS = 10_000;
const STDIN_LIMIT_BYTES = 64 * 1024;
const OUTPUT_LIMIT_BYTES = 4 * 1024;
const REASON_LIMIT_CHARS = 500;
const COMMAND_LIMIT_CHARS = 1_000;
const MATCHER_PATTERN = /^[A-Za-z0-9_|*]{0,200}$/;

/** Parse hooks.json without throwing. Any problem makes the whole file unusable, so a typo cannot half-apply. */
export function parseHooksFile(raw: string): { hooks: UserHooksConfig['hooks']; problem?: string } {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { hooks: {}, problem: 'hooks.json is not valid JSON' };
  }
  if (!json || typeof json !== 'object' || Array.isArray(json)) return { hooks: {}, problem: 'hooks.json must be an object' };
  const declared = (json as { hooks?: unknown }).hooks;
  if (declared === undefined) return { hooks: {} };
  if (!declared || typeof declared !== 'object' || Array.isArray(declared)) return { hooks: {}, problem: '"hooks" must be an object' };
  const known = new Set<string>(HOOK_EVENTS);
  const hooks: NonNullable<UserHooksConfig['hooks']> = {};
  for (const [event, entries] of Object.entries(declared as Record<string, unknown>)) {
    if (!known.has(event)) return { hooks: {}, problem: `unknown hook event "${event.slice(0, 40)}"` };
    if (!Array.isArray(entries)) return { hooks: {}, problem: `${event} must be a list` };
    const parsed: HookEntry[] = [];
    for (const entry of entries) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return { hooks: {}, problem: `${event} has an entry that is not an object` };
      const { command, matcher } = entry as { command?: unknown; matcher?: unknown };
      if (typeof command !== 'string' || !command.trim() || command.length > COMMAND_LIMIT_CHARS)
        return { hooks: {}, problem: `${event} has a command that is empty, not a string, or too long` };
      if (matcher !== undefined && (typeof matcher !== 'string' || !MATCHER_PATTERN.test(matcher)))
        return { hooks: {}, problem: `${event} has a matcher with characters that are not allowed` };
      parsed.push(matcher === undefined ? { command } : { command, matcher });
    }
    hooks[event as UserHookEvent] = parsed;
  }
  return { hooks };
}

/** Files a command names that sit inside the project, read and hashed. A missing file hashes as absent. */
async function namedFiles(root: string, command: string): Promise<Array<{ path: string; sha: string }>> {
  const out: Array<{ path: string; sha: string }> = [];
  const realRoot = await fs.realpath(root).catch(() => path.resolve(root));
  for (const token of command.split(/[\s;&|()<>]+/)) {
    const word = token.replace(/^["']+|["']+$/g, '');
    if (!word || word.startsWith('-')) continue;
    const abs = path.resolve(realRoot, word);
    const rel = path.relative(realRoot, abs);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue;
    try {
      const stat = await fs.stat(abs);
      if (!stat.isFile()) continue;
      const bytes = await fs.readFile(abs);
      out.push({ path: rel.split(path.sep).join('/'), sha: createHash('sha256').update(bytes).digest('hex') });
    } catch {
      /* not a file: the command names something else, such as a program on PATH */
    }
  }
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** Digest the user trusts: the exact hooks.json bytes and the bytes of each file its commands name. */
export async function hookDigest(root: string, hooksRaw: string, entries: HookEntry[]): Promise<string> {
  const commands = [];
  for (const entry of entries) commands.push({ command: entry.command, matcher: entry.matcher ?? '*', files: await namedFiles(root, entry.command) });
  const body = canonicalJson({
    hooks: createHash('sha256').update(hooksRaw).digest('hex'),
    commands,
  });
  return createHash('sha256').update(body).digest('hex');
}

function allEntries(hooks: UserHooksConfig['hooks']): HookEntry[] {
  return HOOK_EVENTS.flatMap((event) => hooks?.[event] ?? []);
}

/** Load and pin the repository's hooks. A missing file is no hooks. Never throws. */
export async function loadUserHooks(root: string): Promise<UserHooksConfig> {
  let raw: string | null = null;
  try {
    raw = await safeReadTextFile(root, '.agent/hooks.json');
  } catch {
    raw = null;
  }
  if (raw === null) return { hooks: {} };
  const parsed = parseHooksFile(raw);
  if (parsed.problem) return { hooks: {}, pinned: { digest: '', trusted: false, count: 0, problem: parsed.problem } };
  const entries = allEntries(parsed.hooks);
  const digest = await hookDigest(root, raw, entries);
  const count = parsed.hooks?.PreToolUse?.length ?? 0;
  const trusted = entries.length > 0 && (await isHookTrusted(root, digest));
  return { hooks: parsed.hooks, pinned: { digest, trusted, count } };
}

/** The hook commands the user is asked to trust, shown on the approval card. */
export function describeHooks(config: UserHooksConfig): string[] {
  return allEntries(config.hooks).map((entry) => `${entry.matcher ? `${entry.matcher}: ` : ''}${entry.command}`);
}

/** Only these variables reach a hook: no tokens, keys or other secrets from the caller's environment. */
function scrubbedEnv(): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    LANG: process.env.LANG ?? 'C.UTF-8',
    TMPDIR: process.env.TMPDIR ?? '/tmp',
    CODOPTIC_HOOK_EVENT: 'PreToolUse',
  // ProcessEnv in this project requires NODE_ENV; a hook gets only the variables above, so the cast is deliberate.
  } as unknown as NodeJS.ProcessEnv;
}

function cleanText(value: string): string {
  // Control characters out (the reason is shown in the chat), and the length capped.
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '').trim().slice(0, REASON_LIMIT_CHARS);
}

interface CommandResult {
  code: number | null;
  timedOut: boolean;
  error?: string;
  stdout: string;
  stderr: string;
}

function runShell(command: string, root: string, stdin: string, timeoutMs: number): Promise<CommandResult> {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    const finish = (result: CommandResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    let child: ReturnType<typeof spawn>;
    try {
      // Own process group, so a timeout can kill the hook's children too. Killing only the shell leaves a child such as
      // `sleep` holding the output pipe open, and the hook never finishes.
      child = spawn('/bin/sh', ['-c', command], { cwd: root, env: scrubbedEnv(), stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    } catch (error) {
      finish({ code: null, timedOut: false, error: error instanceof Error ? error.message : String(error), stdout, stderr });
      return;
    }
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (process.platform !== 'win32' && child.pid !== undefined) process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
    }, timeoutMs);
    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdout.length < OUTPUT_LIMIT_BYTES) stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < OUTPUT_LIMIT_BYTES) stderr += chunk.toString('utf8');
    });
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(stdin);
    child.on('error', (error) => finish({ code: null, timedOut, error: error.message, stdout, stderr }));
    child.on('close', (code) => finish({ code, timedOut, stdout, stderr }));
  });
}

/**
 * Run the PreToolUse commands that match the call. Blocks when a command exits 2, when it fails in any other way,
 * when it times out, or when the file changed after the user trusted it. Never throws.
 */
export async function runPreToolUseHooks(
  config: UserHooksConfig | undefined,
  call: { root: string; runId: string; tool: string; toolInput: Record<string, unknown> },
  opts: { timeoutMs?: number } = {},
): Promise<UserHookDecision> {
  const entries = config?.hooks?.PreToolUse ?? [];
  if (!entries.length || !config?.pinned?.trusted) return { block: false };
  const matching = entries.filter((entry) => {
    if (!entry.matcher || entry.matcher === '*') return true;
    return entry.matcher.split('|').includes(call.tool);
  });
  if (!matching.length) return { block: false };

  // Pinned bytes: the digest is taken again before any command runs. A change since trust blocks, never runs.
  const hooksRaw = await safeReadTextFile(call.root, '.agent/hooks.json').catch(() => null);
  if (hooksRaw === null) return { block: true, reason: 'PreToolUse hooks changed after they were trusted; the call was not run.' };
  const current = await hookDigest(call.root, hooksRaw, allEntries(config.hooks));
  if (current !== config.pinned.digest) return { block: true, reason: 'PreToolUse hooks changed after they were trusted; the call was not run.' };

  let input = JSON.stringify({ event: 'PreToolUse', tool: call.tool, input: call.toolInput, cwd: call.root, runId: call.runId });
  if (Buffer.byteLength(input) > STDIN_LIMIT_BYTES) {
    input = JSON.stringify({ event: 'PreToolUse', tool: call.tool, input: { truncated: true }, cwd: call.root, runId: call.runId });
  }
  const timeoutMs = opts.timeoutMs ?? HOOK_TIMEOUT_MS;
  for (const entry of matching) {
    const result = await runShell(entry.command, call.root, input, timeoutMs);
    if (result.timedOut) return { block: true, reason: `PreToolUse hook timed out after ${Math.round(timeoutMs / 1000)} s; the call was not run.` };
    if (result.error) return { block: true, reason: `PreToolUse hook could not start (${cleanText(result.error)}); the call was not run.` };
    if (result.code === 0) continue;
    if (result.code === 2) {
      const message = cleanText(result.stderr || result.stdout);
      return { block: true, reason: message ? `PreToolUse hook blocked this call: ${message}` : 'PreToolUse hook blocked this call.' };
    }
    return { block: true, reason: `PreToolUse hook exited with code ${result.code ?? 'unknown'}; the call was not run.` };
  }
  return { block: false };
}
