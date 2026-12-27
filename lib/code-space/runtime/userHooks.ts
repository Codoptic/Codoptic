/**
 * Command hooks from the repository's .agent/hooks.json (audit H-01, H-02).
 *
 * The file is written by whoever wrote the repository, so it is inert until the user trusts it. Trust is pinned
 * to a digest of hooks.json and of the files each command names (workspaceTrust.ts). The digest is checked again
 * before every command runs, so a script changed after trust does not run (fail closed).
 *
 * Three events run:
 *   - PreToolUse, before a call. It can stop the call: exit 2, a `{"decision":"block"}` on stdout, or any failure
 *     (fail closed) blocks it.
 *   - PostToolUse, after a call that ran. The call cannot be undone, so the hook can only talk back: exit 2 stderr or
 *     a block reason is added to the tool result for the model. A hook that fails says so, and the call stands.
 *   - Stop, when the agent says it is done. Exit 2 or a block decision sends it back to work with the reason, at
 *     most MAX_STOP_BLOCKS times a run so a hook cannot hold a run forever. A hook that itself fails or times out
 *     does not trap the run.
 * PreCompact hooks run before an automatic compaction; exit 2 or a block decision postpones it once (codeAgentLoop.ts).
 *
 * The command gets the event as JSON on stdin, runs in the project root, and sees a scrubbed environment (no
 * caller variables such as tokens). Its output is shown to the model as data, capped in size.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { canonicalJson } from './pendingToolApproval';
import { isHookTrusted } from './workspaceTrust';
import { safeReadTextFile } from './repoMap';

export const HOOK_EVENTS = ['PreToolUse', 'PostToolUse', 'PreCompact', 'Stop', 'UserPromptSubmit', 'SessionStart', 'SubagentStop'] as const;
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
const RUN_EVENTS: readonly UserHookEvent[] = ['PreToolUse', 'PostToolUse', 'Stop', 'UserPromptSubmit', 'SessionStart', 'PreCompact', 'SubagentStop'];
export function unrunHookEvents(config: UserHooksConfig): UserHookEvent[] {
  return HOOK_EVENTS.filter((event) => !RUN_EVENTS.includes(event) && (config.hooks?.[event]?.length ?? 0) > 0);
}

/** A Stop hook may send one run back to work this many times. After that the run is allowed to finish. */
export const MAX_STOP_BLOCKS = 3;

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

/** True for a compiled program (ELF, Mach-O, PE): installed software, not a script a repository could swap. */
async function isNativeBinary(file: string): Promise<boolean> {
  const handle = await fs.open(file, 'r').catch(() => null);
  if (!handle) return false;
  try {
    const head = Buffer.alloc(0x40);
    const { bytesRead } = await handle.read(head, 0, head.length, 0);
    if (bytesRead < 4) return false;
    const magic = head.subarray(0, 4).toString('hex');
    if (magic === '7f454c46') return true; // ELF
    if (/^(feedface|feedfacf|cefaedfe|cffaedfe)$/.test(magic)) return true; // Mach-O
    // A universal (fat) Mach-O file lists a few architectures after the magic. A Java class file starts with the same four
    // bytes and then a version number, which is far larger, so the count tells them apart.
    if (magic === 'cafebabe' || magic === 'cafebabf') return bytesRead >= 8 && head.readUInt32BE(4) < 30;
    // A PE file has "MZ", then the offset of its "PE\0\0" signature at 0x3c. "MZ" alone is also how a script can start.
    if (head.subarray(0, 2).toString('latin1') === 'MZ' && bytesRead >= 0x40) {
      const offset = head.readUInt32LE(0x3c);
      const signature = Buffer.alloc(4);
      const read = await handle.read(signature, 0, 4, offset);
      return read.bytesRead === 4 && signature.toString('latin1') === 'PE\0\0';
    }
    return false;
  } finally {
    await handle.close();
  }
}

/** The SHA-256 of a file, read as a stream so a large file costs no memory and is not skipped. */
function hashFile(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(file).on('data', (chunk) => hash.update(chunk)).on('error', reject).on('end', () => resolve(hash.digest('hex')));
  });
}

/** Folders the agent itself writes under `.agent`; they must not change a hook's pin. */
const AGENT_OWN_DIRS = new Set(['plans', 'plan-threads', 'tests', 'tests-other', 'scratch', 'environment', 'snapshots']);
/** The most files and bytes one script folder adds to a pin. Past either, the pin says so and covers the first ones in name order. */
const MAX_TREE_FILES = 300;
const MAX_TREE_BYTES = 16 * 1024 * 1024;
/**
 * The pin is checked before every hooked tool call, so a folder's files are not re-read each time: a digest is reused while the
 * file's size, modification time and status-change time are as they were. The status-change time cannot be set by a program, so
 * putting the old modification time back does not hide an edit.
 */
const treeDigestMemo = new Map<string, string>();
const MAX_MEMO = 2_000;
/** A command that runs a script written in package.json (or a Makefile) pins that file too. */
const PACKAGE_RUNNERS = new Map([['npm', 'package.json'], ['npx', 'package.json'], ['pnpm', 'package.json'], ['pnpx', 'package.json'], ['yarn', 'package.json'], ['bun', 'package.json'], ['bunx', 'package.json'], ['make', 'Makefile']]);

/**
 * Every file under a script's folder (QA pass 3 X-04): code the named script loads (`require('./lib.js')`, `source lib.sh`) sits
 * beside it, and used to be outside the pin. node_modules and .git are not walked; under `.agent`, the folders the agent writes
 * itself are skipped. A symlink is pinned by its target text, so swapping a file for a link changes the pin.
 */
async function treeEntries(realRoot: string, relDir: string, budget: { files: number; bytes: number; truncated: boolean }): Promise<Array<{ path: string; sha: string }>> {
  const out: Array<{ path: string; sha: string }> = [];
  const visit = async (rel: string): Promise<void> => {
    const entries = await fs.readdir(path.join(realRoot, rel), { withFileTypes: true }).catch(() => []);
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      if (budget.truncated) return;
      const childRel = `${rel}/${entry.name}`;
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      if (rel === '.agent' && AGENT_OWN_DIRS.has(entry.name)) continue;
      const abs = path.join(realRoot, childRel);
      if (entry.isSymbolicLink()) {
        const target = await fs.readlink(abs).catch(() => '');
        out.push({ path: childRel, sha: `link:${createHash('sha256').update(target).digest('hex')}` });
      } else if (entry.isDirectory()) {
        await visit(childRel);
      } else if (entry.isFile()) {
        const size = await fs.stat(abs).then((info) => info.size, () => 0);
        if (budget.files + 1 > MAX_TREE_FILES || budget.bytes + size > MAX_TREE_BYTES) {
          budget.truncated = true;
          return;
        }
        budget.files += 1;
        budget.bytes += size;
        const info = await fs.stat(abs).catch(() => null);
        const key = info ? `${abs}|${info.size}|${info.mtimeMs}|${info.ctimeMs}|${info.ino}` : '';
        let sha = key ? treeDigestMemo.get(key) : undefined;
        if (!sha) {
          sha = await hashFile(abs).catch(() => 'unreadable');
          if (key && sha !== 'unreadable') {
            if (treeDigestMemo.size >= MAX_MEMO) treeDigestMemo.clear();
            treeDigestMemo.set(key, sha);
          }
        }
        out.push({ path: childRel, sha });
      }
    }
  };
  await visit(relDir);
  return out;
}

/** Files a command names, read and hashed: those inside the project, and scripts outside it. A missing file hashes as absent. */
async function namedFiles(root: string, command: string): Promise<Array<{ path: string; sha: string }>> {
  const out: Array<{ path: string; sha: string }> = [];
  const treeBudget = { files: 0, bytes: 0, truncated: false };
  const pinnedDirs = new Set<string>();
  const realRootForTrees = await fs.realpath(root).catch(() => path.resolve(root));
  const realRoot = await fs.realpath(root).catch(() => path.resolve(root));
  for (const token of command.split(/[\s;&|()<>]+/)) {
    const word = token.replace(/^["']+|["']+$/g, '');
    if (!word || word.startsWith('-')) continue;
    const expanded = word.startsWith('~/') ? path.join(os.homedir(), word.slice(2)) : word;
    const abs = path.resolve(realRoot, expanded);
    const rel = path.relative(realRoot, abs);
    if (!rel) continue;
    const outside = rel.startsWith('..') || path.isAbsolute(rel);
    try {
      const stat = await fs.stat(abs);
      if (!stat.isFile()) continue;
      // A script outside the project is pinned too, or it could change after the user trusted the command and still run
      // (QA C-3). An installed program (a binary: /bin/sh, node) is not, so an operating system update does not ask again.
      if (outside && (await isNativeBinary(abs))) continue;
      out.push({ path: outside ? `abs:${abs.split(path.sep).join('/')}` : rel.split(path.sep).join('/'), sha: await hashFile(abs) });
      // A script in a folder of the project pins the folder; one at the project root pins only itself, not the repository.
      if (!outside) {
        const dir = path.dirname(rel).split(path.sep).join('/');
        if (dir && dir !== '.' && !pinnedDirs.has(dir)) {
          pinnedDirs.add(dir);
          out.push(...(await treeEntries(realRootForTrees, dir, treeBudget)));
        }
      }
    } catch {
      /* not a file: the command names something else, such as a program on PATH */
    }
  }
  // npm run x, pnpm x, make x: the script is written in package.json or the Makefile, which the command never names.
  for (const word of command.split(/[\s;&|()<>]+/)) {
    const file = PACKAGE_RUNNERS.get(word.replace(/^["']+|["']+$/g, ''));
    if (!file) continue;
    const abs = path.join(realRootForTrees, file);
    const sha = await hashFile(abs).catch(() => 'absent');
    if (!out.some((item) => item.path === file)) out.push({ path: file, sha });
  }
  if (treeBudget.truncated) out.push({ path: '!script folder cap', sha: `${MAX_TREE_FILES} files, ${MAX_TREE_BYTES} bytes` });
  const seen = new Set<string>();
  return out
    .filter((item) => (seen.has(item.path) ? false : (seen.add(item.path), true)))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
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
function scrubbedEnv(event: UserHookEvent): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    LANG: process.env.LANG ?? 'C.UTF-8',
    TMPDIR: process.env.TMPDIR ?? '/tmp',
    CODOPTIC_HOOK_EVENT: event,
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

function runShell(command: string, root: string, stdin: string, timeoutMs: number, event: UserHookEvent, outputLimit: number = OUTPUT_LIMIT_BYTES): Promise<CommandResult> {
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
      child = spawn('/bin/sh', ['-c', command], { cwd: root, env: scrubbedEnv(event), stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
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
      // The call ends on the timer, not on the pipe: a grandchild in its own session (setsid, a daemon) survives the group
      // kill and keeps stdout open, and waiting for it to close held the run slot and the workspace lock past the timeout.
      child.stdout?.destroy();
      child.stderr?.destroy();
      finish({ code: null, timedOut: true, stdout, stderr });
    }, timeoutMs);
    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdout.length < outputLimit) stdout += chunk.toString('utf8');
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

/** A JSON `{"decision": "block" | "approve", "reason"?}` the command printed, or null when stdout holds none. */
export function parseHookDecision(stdout: string): { decision: 'block' | 'approve'; reason: string | undefined } | null {
  const text = stdout.trim();
  if (!text.startsWith('{')) return null;
  try {
    const json = JSON.parse(text) as { decision?: unknown; reason?: unknown };
    if (json.decision !== 'block' && json.decision !== 'approve') return null;
    return { decision: json.decision, reason: typeof json.reason === 'string' ? cleanText(json.reason) || undefined : undefined };
  } catch {
    return null;
  }
}

const CHANGED_MESSAGE = (event: UserHookEvent) => `${event} hooks changed after they were trusted`;

/**
 * The commands to run for one event, after the checks that keep a hook honest: the file must be trusted, a command
 * must match the tool, and the digest is taken again so a file changed since trust runs nothing.
 */
async function hooksToRun(
  config: UserHooksConfig | undefined,
  event: UserHookEvent,
  root: string,
  tool: string | null,
): Promise<{ entries: HookEntry[] } | { changed: true } | null> {
  const entries = config?.hooks?.[event] ?? [];
  if (!entries.length || !config?.pinned?.trusted) return null;
  const matching = entries.filter((entry) => {
    if (tool === null || !entry.matcher || entry.matcher === '*') return true;
    return entry.matcher.split('|').includes(tool);
  });
  if (!matching.length) return null;
  // Pinned bytes: the digest is taken again before any command runs. A change since trust runs nothing.
  const hooksRaw = await safeReadTextFile(root, '.agent/hooks.json').catch(() => null);
  if (hooksRaw === null) return { changed: true };
  const current = await hookDigest(root, hooksRaw, allEntries(config.hooks));
  if (current !== config.pinned.digest) return { changed: true };
  return { entries: matching };
}

function capStdin(event: UserHookEvent, body: Record<string, unknown>, fallback: Record<string, unknown>): string {
  const input = JSON.stringify({ event, ...body });
  return Buffer.byteLength(input) > STDIN_LIMIT_BYTES ? JSON.stringify({ event, ...fallback }) : input;
}

/**
 * Run the PreToolUse commands that match the call. Blocks when a command exits 2, prints a block decision, fails in
 * any other way, times out, or when the file changed after the user trusted it. Never throws.
 */
export async function runPreToolUseHooks(
  config: UserHooksConfig | undefined,
  call: { root: string; runId: string; tool: string; toolInput: Record<string, unknown> },
  opts: { timeoutMs?: number } = {},
): Promise<UserHookDecision> {
  const found = await hooksToRun(config, 'PreToolUse', call.root, call.tool);
  if (!found) return { block: false };
  if ('changed' in found) return { block: true, reason: `${CHANGED_MESSAGE('PreToolUse')}; the call was not run.` };
  const input = capStdin('PreToolUse', { tool: call.tool, input: call.toolInput, cwd: call.root, runId: call.runId }, { tool: call.tool, input: { truncated: true }, cwd: call.root, runId: call.runId });
  const timeoutMs = opts.timeoutMs ?? HOOK_TIMEOUT_MS;
  for (const entry of found.entries) {
    const result = await runShell(entry.command, call.root, input, timeoutMs, 'PreToolUse');
    if (result.timedOut) return { block: true, reason: `PreToolUse hook timed out after ${Math.round(timeoutMs / 1000)} s; the call was not run.` };
    if (result.error) return { block: true, reason: `PreToolUse hook could not start (${cleanText(result.error)}); the call was not run.` };
    if (result.code === 0) {
      const decision = parseHookDecision(result.stdout);
      if (decision?.decision === 'block') return { block: true, reason: decision.reason ? `PreToolUse hook blocked this call: ${decision.reason}` : 'PreToolUse hook blocked this call.' };
      continue;
    }
    if (result.code === 2) {
      const message = cleanText(result.stderr || result.stdout);
      return { block: true, reason: message ? `PreToolUse hook blocked this call: ${message}` : 'PreToolUse hook blocked this call.' };
    }
    return { block: true, reason: `PreToolUse hook exited with code ${result.code ?? 'unknown'}; the call was not run.` };
  }
  return { block: false };
}

const POST_OUTPUT_LIMIT_CHARS = 16_000;

export interface PostToolUseResult {
  /** What the hooks said, for the model. Absent when they had nothing to say. */
  feedback?: string;
}

/**
 * Run the PostToolUse commands that match a call that has run. The call stands: a hook can only add a message to its
 * result. Exit 2 stderr, or a block decision's reason, is that message; a hook that fails says so. Never throws.
 */
export async function runPostToolUseHooks(
  config: UserHooksConfig | undefined,
  call: { root: string; runId: string; tool: string; toolInput: Record<string, unknown>; output: string; isError: boolean },
  opts: { timeoutMs?: number } = {},
): Promise<PostToolUseResult> {
  const found = await hooksToRun(config, 'PostToolUse', call.root, call.tool);
  if (!found) return {};
  if ('changed' in found) return { feedback: `${CHANGED_MESSAGE('PostToolUse')}; they did not run.` };
  const truncated = call.output.length > POST_OUTPUT_LIMIT_CHARS;
  const body = { tool: call.tool, input: call.toolInput, output: truncated ? call.output.slice(0, POST_OUTPUT_LIMIT_CHARS) : call.output, outputTruncated: truncated, isError: call.isError, cwd: call.root, runId: call.runId };
  const input = capStdin('PostToolUse', body, { ...body, input: { truncated: true }, output: body.output.slice(0, 2_000) });
  const timeoutMs = opts.timeoutMs ?? HOOK_TIMEOUT_MS;
  const messages: string[] = [];
  for (const entry of found.entries) {
    const result = await runShell(entry.command, call.root, input, timeoutMs, 'PostToolUse');
    if (result.timedOut) {
      messages.push(`PostToolUse hook timed out after ${Math.round(timeoutMs / 1000)} s; the tool call had already run.`);
    } else if (result.error) {
      messages.push(`PostToolUse hook could not start (${cleanText(result.error)}); the tool call had already run.`);
    } else if (result.code === 0) {
      const decision = parseHookDecision(result.stdout);
      if (decision?.decision === 'block' && decision.reason) messages.push(decision.reason);
    } else if (result.code === 2) {
      const message = cleanText(result.stderr || result.stdout);
      if (message) messages.push(message);
    } else {
      messages.push(`PostToolUse hook exited with code ${result.code ?? 'unknown'}; the tool call had already run.`);
    }
  }
  return messages.length ? { feedback: messages.join('\n') } : {};
}

export interface StopHookResult {
  /** True when a hook sent the run back to work. `reason` says why. */
  block: boolean;
  reason?: string;
  /** A hook that could not run (failed, timed out, changed): shown to the user, and it does not hold the run. */
  notice?: string;
}

/**
 * Run the Stop commands when the agent says it is done. Exit 2 or a block decision sends it back to work with the
 * reason. A hook that fails, times out or changed after trust does not trap the run: it finishes, with a notice.
 * `stopHookActive` is true when a Stop hook already sent this run back, so a script can avoid asking forever.
 */
export async function runStopHooks(
  config: UserHooksConfig | undefined,
  call: { root: string; runId: string; summary: string; success: boolean; stopHookActive: boolean },
  opts: { timeoutMs?: number } = {},
  event: 'Stop' | 'SubagentStop' = 'Stop',
): Promise<StopHookResult> {
  const found = await hooksToRun(config, event, call.root, null);
  if (!found) return { block: false };
  if ('changed' in found) return { block: false, notice: `${CHANGED_MESSAGE(event)}; they did not run.` };
  const input = capStdin(event, { summary: call.summary.slice(0, 4_000), success: call.success, stopHookActive: call.stopHookActive, cwd: call.root, runId: call.runId }, { summary: '', success: call.success, stopHookActive: call.stopHookActive, cwd: call.root, runId: call.runId });
  const timeoutMs = opts.timeoutMs ?? HOOK_TIMEOUT_MS;
  const notices: string[] = [];
  for (const entry of found.entries) {
    const result = await runShell(entry.command, call.root, input, timeoutMs, event);
    if (result.timedOut) {
      notices.push(`${event} hook timed out after ${Math.round(timeoutMs / 1000)} s, so it did not check this run.`);
    } else if (result.error) {
      notices.push(`${event} hook could not start (${cleanText(result.error)}), so it did not check this run.`);
    } else if (result.code === 0) {
      const decision = parseHookDecision(result.stdout);
      if (decision?.decision === 'block') return { block: true, reason: decision.reason ?? `A ${event} hook sent this run back to work.` };
    } else if (result.code === 2) {
      return { block: true, reason: cleanText(result.stderr || result.stdout) || `A ${event} hook sent this run back to work.` };
    } else {
      notices.push(`${event} hook exited with code ${result.code ?? 'unknown'}, so it did not check this run.`);
    }
  }
  return notices.length ? { block: false, notice: notices.join(' ') } : { block: false };
}

/** What a UserPromptSubmit or SessionStart hook adds to a run, at most this many characters in all. */
const PROMPT_CONTEXT_CHARS = 8_000;

export interface PromptHookResult {
  /** UserPromptSubmit only: a hook stopped the prompt before any model call. `reason` says why. */
  block: boolean;
  reason?: string;
  /** What the hooks printed, joined. It is added to this run's task as context. */
  context?: string;
  /** A hook that could not run (failed, timed out, changed): shown to the user, and it does not hold the run. */
  notice?: string;
}

/**
 * Run the UserPromptSubmit commands when the person sends a prompt, or the SessionStart commands when a conversation begins
 * (Claude Code parity), or the PreCompact commands just before the thread is summarised (they run for their effect and add no context). Plain text on a clean exit is added to the run as context; a JSON `{"decision":"block"}` or exit 2
 * stops a UserPromptSubmit prompt (a SessionStart hook cannot stop anything: its exit 2 is a notice). Like a Stop hook, one
 * that fails, times out or changed after trust never holds the run.
 */
export async function runPromptHooks(
  config: UserHooksConfig | undefined,
  event: 'UserPromptSubmit' | 'SessionStart' | 'PreCompact',
  call: { root: string; runId: string; prompt?: string; source?: string },
  opts: { timeoutMs?: number } = {},
): Promise<PromptHookResult> {
  const found = await hooksToRun(config, event, call.root, null);
  if (!found) return { block: false };
  if ('changed' in found) return { block: false, notice: `${CHANGED_MESSAGE(event)}; they did not run.` };
  const input = capStdin(event, { prompt: (call.prompt ?? '').slice(0, 8_000), source: call.source, cwd: call.root, runId: call.runId }, { prompt: '', source: call.source, cwd: call.root, runId: call.runId });
  const timeoutMs = opts.timeoutMs ?? HOOK_TIMEOUT_MS;
  const notices: string[] = [];
  const parts: string[] = [];
  let cut = false;
  for (const entry of found.entries) {
    const result = await runShell(entry.command, call.root, input, timeoutMs, event, PROMPT_CONTEXT_CHARS + 1);
    if (result.timedOut) {
      notices.push(`${event} hook timed out after ${Math.round(timeoutMs / 1000)} s, so it added nothing.`);
    } else if (result.error) {
      notices.push(`${event} hook could not start (${cleanText(result.error)}), so it added nothing.`);
    } else if (result.code === 0) {
      const decision = parseHookDecision(result.stdout);
      if (decision?.decision === 'block') {
        if (event === 'UserPromptSubmit') return { block: true, reason: decision.reason ?? 'A UserPromptSubmit hook stopped this prompt.' };
        // A PreCompact block postpones the compaction once (codeAgentLoop.ts holds it); the caller decides.
        if (event === 'PreCompact') return { block: true, reason: decision.reason ?? 'A PreCompact hook asked to wait.' };
        notices.push(`${event} hook answered "block", which a ${event} hook cannot do.`);
      } else if (decision || event === 'PreCompact') {
        // An "approve" decision carries no context, and a PreCompact hook runs for what it does (saving notes), not for what it prints.
      } else {
        const text = stripControl(result.stdout).trim();
        if (text.length > PROMPT_CONTEXT_CHARS) cut = true;
        if (text) parts.push(text.slice(0, PROMPT_CONTEXT_CHARS));
      }
    } else if (result.code === 2 && event === 'UserPromptSubmit') {
      return { block: true, reason: cleanText(result.stderr || result.stdout) || 'A UserPromptSubmit hook stopped this prompt.' };
    } else if (result.code === 2 && event === 'PreCompact') {
      return { block: true, reason: cleanText(result.stderr || result.stdout) || 'A PreCompact hook asked to wait.' };
    } else if (result.code === 2) {
      notices.push(`${event} hook exited with code 2: ${cleanText(result.stderr || result.stdout) || 'no reason given'}.`);
    } else {
      notices.push(`${event} hook exited with code ${result.code ?? 'unknown'}, so it added nothing.`);
    }
  }
  let context = parts.join('\n');
  if (context.length > PROMPT_CONTEXT_CHARS) {
    context = context.slice(0, PROMPT_CONTEXT_CHARS);
    cut = true;
  }
  if (cut) context += '\n[hook output cut]';
  return { block: false, ...(context ? { context } : {}), ...(notices.length ? { notice: notices.join(' ') } : {}) };
}

/** Control characters out, newlines and tabs kept: hook output becomes prompt text, not a terminal line. */
function stripControl(value: string): string {
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
}
