/**
 * Command hooks from the repository's .agent/hooks.json (audit H-01, H-02).
 *
 * The file is written by whoever wrote the repository, so it is inert until the user trusts it. Trust is pinned
 * to a digest of hooks.json and of the files each command names (workspaceTrust.ts). The digest is checked again
 * before every command runs, so a script changed after trust does not run (fail closed).
 *
 * Events that run:
 *   - PreToolUse, before a call. It can stop the call: exit 2, a `{"decision":"block"}` on stdout, or any failure
 *     (fail closed) blocks it.
 *   - PostToolUse, after a call that ran. The call cannot be undone, so the hook can only talk back: exit 2 stderr or
 *     a block reason is added to the tool result for the model. A hook that fails says so, and the call stands.
 *   - PostToolUseFailure, after a call that ran and failed. Same talk-back rules as PostToolUse.
 *   - PermissionRequest, when a call is about to ask the person. A deny refuses the call. An allow does not skip
 *     Codoptic's own approval: the person is still asked.
 *   - Notification, for side effects when a permission prompt is shown. The exit code is ignored.
 *   - FileChanged, after a successful write. The matcher is the file path. Side effects only.
 *   - CwdChanged, after this run enters or leaves a worktree. Side effects only.
 *   - PermissionDenied, after a call is refused. Side effects only.
 *   - PostToolBatch, after the tool calls of one turn have all answered. Printed text is added for the model.
 *   - TaskCompleted, when the run is about to finish. Exit 2 or a block decision sends it back to work, capped like Stop.
 *   - PostCompact, after a conversation is shortened. Side effects only.
 *   - WorktreeCreate, after a worktree is made. Side effects only.
 *   - WorktreeRemove, after a worktree is removed. Side effects only.
 *   - TaskCreated, before a task is written. Exit 2 refuses the write.
 *   - TeammateIdle, when a helper has had no step for a while. Side effects only.
 *   - DirectoryAdded, after a folder is added to the conversation. Side effects only.
 *   - InstructionsLoaded, after the project instructions are read. Printed text is added for the model.
 *   - StopFailure, when a run fails. Side effects only.
 *   - Interrupt, when the person stops a run. Side effects only.
 *   - Setup, when a conversation begins, before SessionStart. Printed text is added for the model.
 *   - UserPromptExpansion, after a slash command or skill fills in the prompt. Exit 2 stops the prompt.
 *   - PreModelSwitch, when this conversation's model changes. Exit 2 refuses the switch.
 *   - PostModelSwitch, after that switch is accepted. Side effects only.
 *   - MessageDisplay, when a finished answer is shown. Side effects only.
 *   - Elicitation, when a tool server asks a form question. Exit 2 declines it.
 *   - ElicitationResult, after that question is answered or declined. Side effects only.
 *   - ConfigChange, after a settings file is written. The matcher is the settings source. Side effects only.
 *   - Stop, when the agent says it is done. Exit 2 or a block decision sends it back to work with the reason, at
 *     most MAX_STOP_BLOCKS times a run so a hook cannot hold a run forever. A hook that itself fails or times out
 *     does not trap the run.
 * PreCompact hooks run before an automatic compaction; exit 2 or a block decision postpones it once (codeAgentLoop.ts).
 * SessionStart, SessionEnd, SubagentStart, SubagentStop and UserPromptSubmit also run.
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
import { substituteUserConfig } from './mcp/plugins';

export const HOOK_EVENTS = ['PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'PermissionRequest', 'PermissionDenied', 'Notification', 'FileChanged', 'CwdChanged', 'ConfigChange', 'PostToolBatch', 'TaskCreated', 'TaskCompleted', 'TeammateIdle', 'PreCompact', 'PostCompact', 'WorktreeCreate', 'WorktreeRemove', 'DirectoryAdded', 'InstructionsLoaded', 'Stop', 'StopFailure', 'Interrupt', 'UserPromptSubmit', 'UserPromptExpansion', 'Setup', 'SessionStart', 'SessionEnd', 'SubagentStart', 'SubagentStop', 'PreModelSwitch', 'PostModelSwitch', 'MessageDisplay', 'Elicitation', 'ElicitationResult'] as const;
export type UserHookEvent = (typeof HOOK_EVENTS)[number];

export interface UserHookDecision {
  block: boolean;
  reason?: string;
  /** Text a PreToolUse hook added for the model when it did not block the call. Shown as the hook's words, never obeyed. */
  context?: string;
}

export interface HookEntry {
  command: string;
  /** Set for a hook a plugin ships: it runs when the plugin is approved, not by the project's trust, and is not part of the project's digest. */
  plugin?: string;
  /** The environment a plugin hook gets: its settings as CLAUDE_PLUGIN_OPTION_<KEY>. */
  env?: Record<string, string>;
  /** Tool names separated by "|", "*" / absent for every tool, or a regular expression that must match the whole tool name. */
  matcher?: string;
  /** Per-hook timeout in milliseconds, from the file's `timeout` in seconds. Absent means HOOK_TIMEOUT_MS. */
  timeoutMs?: number;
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
const RUN_EVENTS: readonly UserHookEvent[] = ['PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'PermissionRequest', 'PermissionDenied', 'Notification', 'FileChanged', 'CwdChanged', 'ConfigChange', 'PostToolBatch', 'TaskCreated', 'TaskCompleted', 'TeammateIdle', 'PostCompact', 'WorktreeCreate', 'WorktreeRemove', 'DirectoryAdded', 'InstructionsLoaded', 'Stop', 'StopFailure', 'Interrupt', 'UserPromptSubmit', 'UserPromptExpansion', 'Setup', 'SessionStart', 'SessionEnd', 'SubagentStart', 'PreCompact', 'SubagentStop', 'PreModelSwitch', 'PostModelSwitch', 'MessageDisplay', 'Elicitation', 'ElicitationResult'];
export function unrunHookEvents(config: UserHooksConfig): UserHookEvent[] {
  return HOOK_EVENTS.filter((event) => !RUN_EVENTS.includes(event) && (config.hooks?.[event]?.length ?? 0) > 0);
}

/** A Stop hook may send one run back to work this many times. After that the run is allowed to finish. */
export const MAX_STOP_BLOCKS = 3;

/** Default timeout for one hook command, and the most a file may ask for. A command that runs longer is killed and blocks the call. */
export const HOOK_TIMEOUT_MS = 60_000;
export const HOOK_TIMEOUT_MAX_MS = 600_000;
const STDIN_LIMIT_BYTES = 64 * 1024;
/** Room for a JSON answer that carries up to ADDITIONAL_CONTEXT_CHARS of context. */
const OUTPUT_LIMIT_BYTES = 16 * 1024;
const REASON_LIMIT_CHARS = 500;
const ADDITIONAL_CONTEXT_CHARS = 10_000;
const COMMAND_LIMIT_CHARS = 1_000;
const MATCHER_LIMIT_CHARS = 200;
/** Plain tool names with "|" and "*": compared as a list, never as a pattern. */
const PLAIN_MATCHER = /^[A-Za-z0-9_|*]*$/;

/**
 * A regular-expression matcher, compiled once when the file is read. Anchored to the whole tool name, length-limited, and refused
 * when a quantified group holds another quantifier (`(a+)+`), the shape that can take exponential time. This is a heuristic guard,
 * not a proof; the length limit and the per-call timeout bound what remains.
 */
export function compileToolMatcher(matcher: string): RegExp | null {
  if (matcher.length > MATCHER_LIMIT_CHARS) return null;
  if (/\((?:[^()\\]|\\.)*[+*}](?:[^()\\]|\\.)*\)[+*{]/.test(matcher)) return null;
  try {
    return new RegExp(`^(?:${matcher})$`);
  } catch {
    return null;
  }
}

/** Whether a hook's matcher covers a tool. No matcher, "" or "*" covers every tool; null tool (events without a tool) always matches. */
export function matcherCovers(matcher: string | undefined, tool: string | null): boolean {
  if (tool === null || !matcher || matcher === '*') return true;
  if (PLAIN_MATCHER.test(matcher)) return matcher.split('|').includes(tool);
  const compiled = compileToolMatcher(matcher);
  return compiled ? compiled.test(tool.slice(0, MATCHER_LIMIT_CHARS)) : false;
}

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
      const outer = entry as { command?: unknown; matcher?: unknown; timeout?: unknown; hooks?: unknown };
      // Claude's nested shape: a matcher with a list of hooks. The flat shape is one command with its own matcher.
      const inner: unknown[] = Array.isArray(outer.hooks) ? outer.hooks : [outer];
      if (outer.hooks !== undefined && !Array.isArray(outer.hooks)) return { hooks: {}, problem: `${event} has a "hooks" entry that is not a list` };
      for (const hook of inner) {
        if (!hook || typeof hook !== 'object' || Array.isArray(hook)) return { hooks: {}, problem: `${event} has a hook that is not an object` };
        const item = hook as { type?: unknown; command?: unknown; timeout?: unknown };
        if (item.type !== undefined && item.type !== 'command') return { hooks: {}, problem: `${event} has a "${String(item.type).slice(0, 20)}" hook; only command hooks run here` };
        const { command } = item;
        if (typeof command !== 'string' || !command.trim() || command.length > COMMAND_LIMIT_CHARS)
          return { hooks: {}, problem: `${event} has a command that is empty, not a string, or too long` };
        const matcher = outer.matcher;
        if (matcher !== undefined && (typeof matcher !== 'string' || matcher.length > MATCHER_LIMIT_CHARS || (!PLAIN_MATCHER.test(matcher) && !compileToolMatcher(matcher))))
          return { hooks: {}, problem: `${event} has a matcher that is too long or is not a valid pattern` };
        const timeout = item.timeout ?? outer.timeout;
        if (timeout !== undefined && (typeof timeout !== 'number' || !Number.isFinite(timeout) || timeout <= 0 || timeout * 1000 > HOOK_TIMEOUT_MAX_MS))
          return { hooks: {}, problem: `${event} has a timeout that is not between 1 and ${HOOK_TIMEOUT_MAX_MS / 1000} seconds` };
        parsed.push({
          command,
          ...(typeof matcher === 'string' ? { matcher } : {}),
          ...(typeof timeout === 'number' ? { timeoutMs: Math.round(timeout * 1000) } : {}),
        });
      }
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
  const words = command.split(/[\s;&|()<>]+/).map((token) => token.replace(/^["']+|["']+$/g, '')).filter(Boolean);
  const runners = new Set(['node', 'bash', 'sh', 'zsh', 'python', 'python3', 'tsx', 'bun']);
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index]!;
    if (word.startsWith('-')) continue;
    const expanded = word.startsWith('~/') ? path.join(os.homedir(), word.slice(2)) : word;
    const abs = path.resolve(realRoot, expanded);
    const rel = path.relative(realRoot, abs);
    if (!rel) continue;
    // Pin a file the command runs. A path the command only writes, such as `touch out`, must not join the digest:
    // the file appears when the hook runs, and the next hook would then look changed and refuse to run.
    const previous = words[index - 1] ?? '';
    const ran = index === 0 || runners.has(path.basename(previous)) || /\.(?:[cm]?js|ts|sh|py)$/i.test(word);
    if (!ran) continue;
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
  for (const entry of entries.filter((item) => !item.plugin)) commands.push({ command: entry.command, matcher: entry.matcher ?? '*', files: await namedFiles(root, entry.command) });
  const body = canonicalJson({
    hooks: createHash('sha256').update(hooksRaw).digest('hex'),
    commands,
  });
  return createHash('sha256').update(body).digest('hex');
}

function allEntries(hooks: UserHooksConfig['hooks']): HookEntry[] {
  return HOOK_EVENTS.flatMap((event) => hooks?.[event] ?? []).filter((entry) => !entry.plugin);
}

/**
 * A plugin's hook file, parsed by the same rules as the project's, with its settings put in place: a plain one in the command, a secret
 * one through the environment. Each entry says which plugin it is from.
 */
export function pluginHookEntries(
  plugin: string,
  hooks: Partial<Record<UserHookEvent, Array<Pick<HookEntry, 'command' | 'matcher' | 'timeoutMs'>>>>,
  plain: Record<string, string>,
  secrets: Set<string>,
  env: Record<string, string>,
): Partial<Record<UserHookEvent, HookEntry[]>> {
  const out: Partial<Record<UserHookEvent, HookEntry[]>> = {};
  for (const event of HOOK_EVENTS) {
    const entries = hooks[event];
    if (!entries?.length) continue;
    out[event] = entries.map((entry) => ({
      ...entry,
      command: substituteUserConfig(entry.command, plain, secrets, 'hook'),
      plugin,
      env,
    }));
  }
  return out;
}

/** The project's hooks, with every approved plugin's hooks added to the same events. */
function withPluginHooks(hooks: UserHooksConfig['hooks'], plugins: Array<Partial<Record<UserHookEvent, HookEntry[]>>>): UserHooksConfig['hooks'] {
  const out: Partial<Record<UserHookEvent, HookEntry[]>> = { ...hooks };
  for (const set of plugins) {
    for (const event of HOOK_EVENTS) {
      const extra = set[event];
      if (extra?.length) out[event] = [...(out[event] ?? []), ...extra];
    }
  }
  return out;
}

/** Load and pin the repository's hooks. A missing file is no hooks. Never throws. */
export async function loadUserHooks(root: string): Promise<UserHooksConfig> {
  const project = await loadProjectHooks(root);
  const { approvedPluginHookFiles } = await import('./mcp/plugins');
  const plugins: Array<Partial<Record<UserHookEvent, HookEntry[]>>> = [];
  for (const file of await approvedPluginHookFiles(root).catch(() => [])) {
    const parsed = parseHooksFile(file.text);
    if (parsed.problem || !parsed.hooks) continue;
    plugins.push(pluginHookEntries(file.name, parsed.hooks, file.plain, file.secrets, file.env));
  }
  return plugins.length ? { ...project, hooks: withPluginHooks(project.hooks, plugins) } : project;
}

async function loadProjectHooks(root: string): Promise<UserHooksConfig> {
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

export interface ListedHook {
  event: UserHookEvent;
  command: string;
  matcher?: string;
  plugin?: string;
}

/** Every hook this project would run, including plugin hooks, for `/hooks`. */
export function listedHooks(config: UserHooksConfig): ListedHook[] {
  return HOOK_EVENTS.flatMap((event) => (config.hooks?.[event] ?? []).map((entry) => ({
    event,
    command: entry.command,
    ...(entry.matcher ? { matcher: entry.matcher } : {}),
    ...(entry.plugin ? { plugin: entry.plugin } : {}),
  })));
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

function runShell(command: string, root: string, stdin: string, timeoutMs: number, event: UserHookEvent, outputLimit: number = OUTPUT_LIMIT_BYTES, extraEnv: Record<string, string> = {}): Promise<CommandResult> {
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
      child = spawn('/bin/sh', ['-c', command], { cwd: root, env: { ...scrubbedEnv(event), ...extraEnv }, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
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

/**
 * What a hook printed as JSON: the flat `decision`, and Claude's `hookSpecificOutput` with `permissionDecision` and
 * `additionalContext`. Text that is not JSON gives nothing. Unknown values are ignored, never obeyed.
 */
export interface HookOutput {
  decision?: 'block' | 'approve';
  reason?: string;
  permissionDecision?: 'allow' | 'deny' | 'ask';
  /** PermissionRequest: deny refuses the question; allow is ignored so Codoptic still asks. */
  permissionBehavior?: 'allow' | 'deny';
  additionalContext?: string;
}

export function parseHookOutput(stdout: string): HookOutput {
  const text = stdout.trim();
  if (!text.startsWith('{')) return {};
  let json: Record<string, unknown>;
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return {};
  }
  const out: HookOutput = {};
  if (json.decision === 'block' || json.decision === 'approve') out.decision = json.decision;
  if (typeof json.reason === 'string') out.reason = cleanText(json.reason) || undefined;
  const specific = json.hookSpecificOutput;
  if (specific && typeof specific === 'object' && !Array.isArray(specific)) {
    const item = specific as Record<string, unknown>;
    if (item.permissionDecision === 'allow' || item.permissionDecision === 'deny' || item.permissionDecision === 'ask') out.permissionDecision = item.permissionDecision;
    const nested = item.decision;
    if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
      const behavior = (nested as { behavior?: unknown }).behavior;
      if (behavior === 'allow' || behavior === 'deny') out.permissionBehavior = behavior;
      const message = typeof (nested as { message?: unknown }).message === 'string' ? cleanText((nested as { message: string }).message) : '';
      if (message && !out.reason) out.reason = message;
    }
    const reason = typeof item.permissionDecisionReason === 'string' ? cleanText(item.permissionDecisionReason) : '';
    if (reason && !out.reason) out.reason = reason;
    if (typeof item.additionalContext === 'string') out.additionalContext = stripControl(item.additionalContext).slice(0, ADDITIONAL_CONTEXT_CHARS);
  }
  return out;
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
  // A project's hooks run only when the project's file is trusted; a plugin's run because the plugin was approved.
  const all = config?.hooks?.[event] ?? [];
  const entries = all.filter((entry) => entry.plugin || config?.pinned?.trusted);
  if (!entries.length) return null;
  const matching = entries.filter((entry) => matcherCovers(entry.matcher, tool));
  if (!matching.length) return null;
  if (matching.some((entry) => !entry.plugin)) {
    // Pinned bytes: the digest is taken again before any project command runs. A change since trust runs nothing.
    const hooksRaw = await safeReadTextFile(root, '.agent/hooks.json').catch(() => null);
    if (hooksRaw === null) return { changed: true };
    const current = await hookDigest(root, hooksRaw, allEntries(config?.hooks));
    if (current !== config?.pinned?.digest) return { changed: true };
  }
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
  const contexts: string[] = [];
  for (const entry of found.entries) {
    const timeoutMs = opts.timeoutMs ?? entry.timeoutMs ?? HOOK_TIMEOUT_MS;
    const result = await runShell(entry.command, call.root, input, timeoutMs, 'PreToolUse', OUTPUT_LIMIT_BYTES, entry.env);
    if (result.timedOut) return { block: true, reason: `PreToolUse hook timed out after ${Math.round(timeoutMs / 1000)} s; the call was not run.` };
    if (result.error) return { block: true, reason: `PreToolUse hook could not start (${cleanText(result.error)}); the call was not run.` };
    if (result.code === 0) {
      // "deny" or "block" stops the call and wins over any allow. "allow" changes nothing: Codoptic's own approvals and refusals still apply.
      const out = parseHookOutput(result.stdout);
      if (out.decision === 'block' || out.permissionDecision === 'deny') return { block: true, reason: out.reason ? `PreToolUse hook blocked this call: ${out.reason}` : 'PreToolUse hook blocked this call.' };
      if (out.additionalContext) contexts.push(out.additionalContext);
      continue;
    }
    if (result.code === 2) {
      const message = cleanText(result.stderr || result.stdout);
      return { block: true, reason: message ? `PreToolUse hook blocked this call: ${message}` : 'PreToolUse hook blocked this call.' };
    }
    return { block: true, reason: `PreToolUse hook exited with code ${result.code ?? 'unknown'}; the call was not run.` };
  }
  const context = contexts.join('\n').slice(0, ADDITIONAL_CONTEXT_CHARS);
  return context ? { block: false, context } : { block: false };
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
  call: { root: string; runId: string; tool: string; toolInput: Record<string, unknown>; output: string; isError: boolean; event?: 'PostToolUse' | 'PostToolUseFailure' },
  opts: { timeoutMs?: number } = {},
): Promise<PostToolUseResult> {
  const event = call.event ?? 'PostToolUse';
  const found = await hooksToRun(config, event, call.root, call.tool);
  if (!found) return {};
  if ('changed' in found) return { feedback: `${CHANGED_MESSAGE(event)}; they did not run.` };
  const truncated = call.output.length > POST_OUTPUT_LIMIT_CHARS;
  const body = { tool: call.tool, input: call.toolInput, output: truncated ? call.output.slice(0, POST_OUTPUT_LIMIT_CHARS) : call.output, outputTruncated: truncated, isError: call.isError, cwd: call.root, runId: call.runId };
  const input = capStdin(event, body, { ...body, input: { truncated: true }, output: body.output.slice(0, 2_000) });
  const messages: string[] = [];
  for (const entry of found.entries) {
    const timeoutMs = opts.timeoutMs ?? entry.timeoutMs ?? HOOK_TIMEOUT_MS;
    const result = await runShell(entry.command, call.root, input, timeoutMs, event, OUTPUT_LIMIT_BYTES, entry.env);
    if (result.timedOut) {
      messages.push(`${event} hook timed out after ${Math.round(timeoutMs / 1000)} s; the tool call had already run.`);
    } else if (result.error) {
      messages.push(`${event} hook could not start (${cleanText(result.error)}); the tool call had already run.`);
    } else if (result.code === 0) {
      const out = parseHookOutput(result.stdout);
      if (out.decision === 'block' && out.reason) messages.push(out.reason);
      if (out.additionalContext) messages.push(out.additionalContext);
    } else if (result.code === 2) {
      const message = cleanText(result.stderr || result.stdout);
      if (message) messages.push(message);
    } else {
      messages.push(`${event} hook exited with code ${result.code ?? 'unknown'}; the tool call had already run.`);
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
  const notices: string[] = [];
  for (const entry of found.entries) {
    const timeoutMs = opts.timeoutMs ?? entry.timeoutMs ?? HOOK_TIMEOUT_MS;
    const result = await runShell(entry.command, call.root, input, timeoutMs, event, OUTPUT_LIMIT_BYTES, entry.env);
    if (result.timedOut) {
      notices.push(`${event} hook timed out after ${Math.round(timeoutMs / 1000)} s, so it did not check this run.`);
    } else if (result.error) {
      notices.push(`${event} hook could not start (${cleanText(result.error)}), so it did not check this run.`);
    } else if (result.code === 0) {
      const decision = parseHookOutput(result.stdout);
      if (decision.decision === 'block') return { block: true, reason: decision.reason ?? `A ${event} hook sent this run back to work.` };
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
  /** UserPromptSubmit and UserPromptExpansion: a hook stopped the prompt before any model call. `reason` says why. */
  block: boolean;
  reason?: string;
  /** What the hooks printed, joined. It is added to this run's task as context. */
  context?: string;
  /** A hook that could not run (failed, timed out, changed): shown to the user, and it does not hold the run. */
  notice?: string;
}

/**
 * Run the UserPromptSubmit commands when the person sends a prompt, or the SessionStart commands when a conversation begins
 * (Claude Code parity), or the PreCompact commands just before the thread is summarised (they run for their effect and add no context),
 * or SubagentStart when a helper is spawned (context only), or SessionEnd when a run ends (side effects only). Plain text on a clean exit is added to the run as context; a JSON `{"decision":"block"}` or exit 2
 * stops a UserPromptSubmit or UserPromptExpansion prompt (a Setup, SessionStart, SubagentStart or SessionEnd hook cannot stop anything: its exit 2 is a notice). Like a Stop hook, one
 * that fails, times out or changed after trust never holds the run.
 */
export async function runPromptHooks(
  config: UserHooksConfig | undefined,
  event: 'UserPromptSubmit' | 'UserPromptExpansion' | 'Setup' | 'SessionStart' | 'PreCompact' | 'SubagentStart' | 'SessionEnd',
  call: { root: string; runId: string; prompt?: string; source?: string },
  opts: { timeoutMs?: number } = {},
): Promise<PromptHookResult> {
  const found = await hooksToRun(config, event, call.root, event === 'SubagentStart' ? (call.source ?? null) : null);
  if (!found) return { block: false };
  if ('changed' in found) return { block: false, notice: `${CHANGED_MESSAGE(event)}; they did not run.` };
  const input = capStdin(event, { prompt: (call.prompt ?? '').slice(0, 8_000), source: call.source, agent_type: event === 'SubagentStart' ? call.source : undefined, cwd: call.root, runId: call.runId }, { prompt: '', source: call.source, agent_type: event === 'SubagentStart' ? call.source : undefined, cwd: call.root, runId: call.runId });
  const notices: string[] = [];
  const parts: string[] = [];
  let cut = false;
  for (const entry of found.entries) {
    const timeoutMs = opts.timeoutMs ?? entry.timeoutMs ?? HOOK_TIMEOUT_MS;
    const result = await runShell(entry.command, call.root, input, timeoutMs, event, PROMPT_CONTEXT_CHARS + 1, entry.env);
    if (result.timedOut) {
      notices.push(`${event} hook timed out after ${Math.round(timeoutMs / 1000)} s, so it added nothing.`);
    } else if (result.error) {
      notices.push(`${event} hook could not start (${cleanText(result.error)}), so it added nothing.`);
    } else if (result.code === 0) {
      const decision = parseHookOutput(result.stdout);
      if (decision.decision === 'block') {
        if (event === 'UserPromptSubmit' || event === 'UserPromptExpansion') return { block: true, reason: decision.reason ?? `A ${event} hook stopped this prompt.` };
        // A PreCompact block postpones the compaction once (codeAgentLoop.ts holds it); the caller decides.
        if (event === 'PreCompact') return { block: true, reason: decision.reason ?? 'A PreCompact hook asked to wait.' };
        notices.push(`${event} hook answered "block", which a ${event} hook cannot do.`);
      } else if (decision.additionalContext) {
        parts.push(decision.additionalContext);
      } else if (decision.decision || decision.permissionDecision || event === 'PreCompact' || event === 'SessionEnd') {
        // An "approve" decision carries no context, and a PreCompact or SessionEnd hook runs for what it does, not for what it prints.
      } else {
        const text = stripControl(result.stdout).trim();
        if (text.length > PROMPT_CONTEXT_CHARS) cut = true;
        if (text) parts.push(text.slice(0, PROMPT_CONTEXT_CHARS));
      }
    } else if (result.code === 2 && (event === 'UserPromptSubmit' || event === 'UserPromptExpansion')) {
      return { block: true, reason: cleanText(result.stderr || result.stdout) || `A ${event} hook stopped this prompt.` };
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

export interface PermissionRequestResult {
  deny: boolean;
  reason?: string;
  notice?: string;
}

/**
 * Run PermissionRequest hooks when a call is about to ask the person. A deny refuses the call. An allow does not skip
 * Codoptic's own approval: the person is still asked. Exit 2 is not a decision on this event (Claude Code parity).
 */
export async function runPermissionRequestHooks(
  config: UserHooksConfig | undefined,
  call: { root: string; runId: string; tool: string; toolInput: Record<string, unknown> },
  opts: { timeoutMs?: number } = {},
): Promise<PermissionRequestResult> {
  const found = await hooksToRun(config, 'PermissionRequest', call.root, call.tool);
  if (!found) return { deny: false };
  if ('changed' in found) return { deny: false, notice: `${CHANGED_MESSAGE('PermissionRequest')}; they did not run.` };
  const input = capStdin('PermissionRequest', { tool: call.tool, input: call.toolInput, cwd: call.root, runId: call.runId }, { tool: call.tool, input: { truncated: true }, cwd: call.root, runId: call.runId });
  const notices: string[] = [];
  for (const entry of found.entries) {
    const timeoutMs = opts.timeoutMs ?? entry.timeoutMs ?? HOOK_TIMEOUT_MS;
    const result = await runShell(entry.command, call.root, input, timeoutMs, 'PermissionRequest', OUTPUT_LIMIT_BYTES, entry.env);
    if (result.timedOut) {
      notices.push(`PermissionRequest hook timed out after ${Math.round(timeoutMs / 1000)} s, so it did not decide.`);
    } else if (result.error) {
      notices.push(`PermissionRequest hook could not start (${cleanText(result.error)}), so it did not decide.`);
    } else if (result.code === 0) {
      const out = parseHookOutput(result.stdout);
      if (out.permissionBehavior === 'deny' || out.permissionDecision === 'deny') {
        return { deny: true, reason: out.reason ?? 'A PermissionRequest hook denied this call.', ...(notices.length ? { notice: notices.join(' ') } : {}) };
      }
    } else {
      notices.push(`PermissionRequest hook exited with code ${result.code ?? 'unknown'}, so it did not decide.`);
    }
  }
  return { deny: false, ...(notices.length ? { notice: notices.join(' ') } : {}) };
}

/**
 * Run Notification hooks. They are for side effects: the exit code is ignored, and a failure is not shown to the model.
 */
export async function runNotificationHooks(
  config: UserHooksConfig | undefined,
  call: { root: string; runId: string; type: string; message: string },
  opts: { timeoutMs?: number } = {},
): Promise<void> {
  const found = await hooksToRun(config, 'Notification', call.root, call.type);
  if (!found || 'changed' in found) return;
  const input = capStdin('Notification', { notification_type: call.type, message: call.message.slice(0, 2_000), cwd: call.root, runId: call.runId }, { notification_type: call.type, message: '', cwd: call.root, runId: call.runId });
  for (const entry of found.entries) {
    const timeoutMs = opts.timeoutMs ?? entry.timeoutMs ?? HOOK_TIMEOUT_MS;
    await runShell(entry.command, call.root, input, timeoutMs, 'Notification', OUTPUT_LIMIT_BYTES, entry.env);
  }
}

/**
 * Run FileChanged hooks after a successful write. They are for side effects: the exit code is ignored.
 * The matcher is the file path.
 */
export async function runFileChangedHooks(
  config: UserHooksConfig | undefined,
  call: { root: string; runId: string; path: string; tool: string },
  opts: { timeoutMs?: number } = {},
): Promise<void> {
  const found = await hooksToRun(config, 'FileChanged', call.root, call.path);
  if (!found || 'changed' in found) return;
  const input = capStdin('FileChanged', { file_path: call.path, tool: call.tool, cwd: call.root, runId: call.runId }, { file_path: call.path, tool: call.tool, cwd: call.root, runId: call.runId });
  for (const entry of found.entries) {
    const timeoutMs = opts.timeoutMs ?? entry.timeoutMs ?? HOOK_TIMEOUT_MS;
    await runShell(entry.command, call.root, input, timeoutMs, 'FileChanged', OUTPUT_LIMIT_BYTES, entry.env);
  }
}

/**
 * Run CwdChanged hooks after this run enters or leaves a worktree. Side effects only.
 */
export async function runCwdChangedHooks(
  config: UserHooksConfig | undefined,
  call: { root: string; runId: string; cwd: string; previous: string },
  opts: { timeoutMs?: number } = {},
): Promise<void> {
  const found = await hooksToRun(config, 'CwdChanged', call.root, call.cwd);
  if (!found || 'changed' in found) return;
  const input = capStdin('CwdChanged', { cwd: call.cwd, previous_cwd: call.previous, runId: call.runId }, { cwd: call.cwd, previous_cwd: call.previous, runId: call.runId });
  for (const entry of found.entries) {
    const timeoutMs = opts.timeoutMs ?? entry.timeoutMs ?? HOOK_TIMEOUT_MS;
    await runShell(entry.command, call.root, input, timeoutMs, 'CwdChanged', OUTPUT_LIMIT_BYTES, entry.env);
  }
}

/**
 * Run PermissionDenied hooks after a call is refused. Side effects only: the exit code is ignored.
 */
export async function runPermissionDeniedHooks(
  config: UserHooksConfig | undefined,
  call: { root: string; runId: string; tool: string; reason: string },
  opts: { timeoutMs?: number } = {},
): Promise<void> {
  const found = await hooksToRun(config, 'PermissionDenied', call.root, call.tool);
  if (!found || 'changed' in found) return;
  const input = capStdin('PermissionDenied', { tool: call.tool, reason: call.reason.slice(0, 2_000), cwd: call.root, runId: call.runId }, { tool: call.tool, reason: '', cwd: call.root, runId: call.runId });
  for (const entry of found.entries) {
    const timeoutMs = opts.timeoutMs ?? entry.timeoutMs ?? HOOK_TIMEOUT_MS;
    await runShell(entry.command, call.root, input, timeoutMs, 'PermissionDenied', OUTPUT_LIMIT_BYTES, entry.env);
  }
}

/**
 * Run PostToolBatch hooks after every call of one turn has answered. Printed text is added for the model.
 * A failure is a notice; it does not undo the calls.
 */
export async function runPostToolBatchHooks(
  config: UserHooksConfig | undefined,
  call: { root: string; runId: string; tools: string[] },
  opts: { timeoutMs?: number } = {},
): Promise<PromptHookResult> {
  const found = await hooksToRun(config, 'PostToolBatch', call.root, null);
  if (!found) return { block: false };
  if ('changed' in found) return { block: false, notice: `${CHANGED_MESSAGE('PostToolBatch')}; they did not run.` };
  const tools = call.tools.slice(0, 40);
  const input = capStdin('PostToolBatch', { tools, cwd: call.root, runId: call.runId }, { tools: [], cwd: call.root, runId: call.runId });
  const notices: string[] = [];
  const parts: string[] = [];
  for (const entry of found.entries) {
    const timeoutMs = opts.timeoutMs ?? entry.timeoutMs ?? HOOK_TIMEOUT_MS;
    const result = await runShell(entry.command, call.root, input, timeoutMs, 'PostToolBatch', PROMPT_CONTEXT_CHARS + 1, entry.env);
    if (result.timedOut) {
      notices.push(`PostToolBatch hook timed out after ${Math.round(timeoutMs / 1000)} s, so it added nothing.`);
    } else if (result.error) {
      notices.push(`PostToolBatch hook could not start (${cleanText(result.error)}), so it added nothing.`);
    } else if (result.code === 0) {
      const decision = parseHookOutput(result.stdout);
      if (decision.additionalContext) parts.push(decision.additionalContext);
      else if (!decision.decision && !decision.permissionDecision) {
        const text = stripControl(result.stdout).trim();
        if (text) parts.push(text.slice(0, PROMPT_CONTEXT_CHARS));
      }
    } else {
      notices.push(`PostToolBatch hook exited with code ${result.code ?? 'unknown'}, so it added nothing.`);
    }
  }
  const context = parts.join('\n').slice(0, PROMPT_CONTEXT_CHARS);
  return { block: false, ...(context ? { context } : {}), ...(notices.length ? { notice: notices.join(' ') } : {}) };
}

/**
 * Run TaskCompleted hooks when the run is about to finish. Exit 2 or a block decision sends it back to work.
 * A hook that fails, times out or changed after trust does not trap the run.
 */
export async function runTaskCompletedHooks(
  config: UserHooksConfig | undefined,
  call: { root: string; runId: string; summary: string; success: boolean; taskHookActive: boolean },
  opts: { timeoutMs?: number } = {},
): Promise<StopHookResult> {
  const found = await hooksToRun(config, 'TaskCompleted', call.root, null);
  if (!found) return { block: false };
  if ('changed' in found) return { block: false, notice: `${CHANGED_MESSAGE('TaskCompleted')}; they did not run.` };
  const input = capStdin('TaskCompleted', { summary: call.summary.slice(0, 4_000), success: call.success, taskHookActive: call.taskHookActive, cwd: call.root, runId: call.runId }, { summary: '', success: call.success, taskHookActive: call.taskHookActive, cwd: call.root, runId: call.runId });
  const notices: string[] = [];
  for (const entry of found.entries) {
    const timeoutMs = opts.timeoutMs ?? entry.timeoutMs ?? HOOK_TIMEOUT_MS;
    const result = await runShell(entry.command, call.root, input, timeoutMs, 'TaskCompleted', OUTPUT_LIMIT_BYTES, entry.env);
    if (result.timedOut) {
      notices.push(`TaskCompleted hook timed out after ${Math.round(timeoutMs / 1000)} s, so it did not check this run.`);
    } else if (result.error) {
      notices.push(`TaskCompleted hook could not start (${cleanText(result.error)}), so it did not check this run.`);
    } else if (result.code === 0) {
      const decision = parseHookOutput(result.stdout);
      if (decision.decision === 'block') return { block: true, reason: decision.reason ?? 'A TaskCompleted hook sent this run back to work.' };
    } else if (result.code === 2) {
      return { block: true, reason: cleanText(result.stderr || result.stdout) || 'A TaskCompleted hook sent this run back to work.' };
    } else {
      notices.push(`TaskCompleted hook exited with code ${result.code ?? 'unknown'}, so it did not check this run.`);
    }
  }
  return notices.length ? { block: false, notice: notices.join(' ') } : { block: false };
}

/**
 * Run PostCompact hooks after a conversation is shortened. Side effects only.
 */
export async function runPostCompactHooks(
  config: UserHooksConfig | undefined,
  call: { root: string; runId: string; source: string },
  opts: { timeoutMs?: number } = {},
): Promise<void> {
  const found = await hooksToRun(config, 'PostCompact', call.root, call.source);
  if (!found || 'changed' in found) return;
  const input = capStdin('PostCompact', { source: call.source, cwd: call.root, runId: call.runId }, { source: call.source, cwd: call.root, runId: call.runId });
  for (const entry of found.entries) {
    const timeoutMs = opts.timeoutMs ?? entry.timeoutMs ?? HOOK_TIMEOUT_MS;
    await runShell(entry.command, call.root, input, timeoutMs, 'PostCompact', OUTPUT_LIMIT_BYTES, entry.env);
  }
}

/**
 * Run WorktreeCreate hooks after a worktree is made. Side effects only. The matcher is the worktree id.
 */
export async function runWorktreeCreateHooks(
  config: UserHooksConfig | undefined,
  call: { root: string; runId: string; id: string; path: string },
  opts: { timeoutMs?: number } = {},
): Promise<void> {
  const found = await hooksToRun(config, 'WorktreeCreate', call.root, call.id);
  if (!found || 'changed' in found) return;
  const input = capStdin('WorktreeCreate', { worktree_id: call.id, path: call.path, cwd: call.root, runId: call.runId }, { worktree_id: call.id, path: call.path, cwd: call.root, runId: call.runId });
  for (const entry of found.entries) {
    const timeoutMs = opts.timeoutMs ?? entry.timeoutMs ?? HOOK_TIMEOUT_MS;
    await runShell(entry.command, call.root, input, timeoutMs, 'WorktreeCreate', OUTPUT_LIMIT_BYTES, entry.env);
  }
}

/**
 * Run WorktreeRemove hooks after a worktree is removed. Side effects only. The matcher is the worktree id.
 */
export async function runWorktreeRemoveHooks(
  config: UserHooksConfig | undefined,
  call: { root: string; runId: string; id: string; path: string },
  opts: { timeoutMs?: number } = {},
): Promise<void> {
  const found = await hooksToRun(config, 'WorktreeRemove', call.root, call.id);
  if (!found || 'changed' in found) return;
  const input = capStdin('WorktreeRemove', { worktree_id: call.id, path: call.path, cwd: call.root, runId: call.runId }, { worktree_id: call.id, path: call.path, cwd: call.root, runId: call.runId });
  for (const entry of found.entries) {
    const timeoutMs = opts.timeoutMs ?? entry.timeoutMs ?? HOOK_TIMEOUT_MS;
    await runShell(entry.command, call.root, input, timeoutMs, 'WorktreeRemove', OUTPUT_LIMIT_BYTES, entry.env);
  }
}

async function runSideEffectHooks(
  config: UserHooksConfig | undefined,
  event: 'TeammateIdle' | 'DirectoryAdded' | 'StopFailure' | 'Interrupt' | 'PostModelSwitch' | 'MessageDisplay' | 'ElicitationResult' | 'ConfigChange',
  root: string,
  matcher: string | null,
  body: Record<string, unknown>,
  opts: { timeoutMs?: number } = {},
): Promise<void> {
  const found = await hooksToRun(config, event, root, matcher);
  if (!found || 'changed' in found) return;
  const input = capStdin(event, body, body);
  for (const entry of found.entries) {
    const timeoutMs = opts.timeoutMs ?? entry.timeoutMs ?? HOOK_TIMEOUT_MS;
    await runShell(entry.command, root, input, timeoutMs, event, OUTPUT_LIMIT_BYTES, entry.env);
  }
}

/** Run TaskCreated hooks before a task is written. Exit 2 or a block decision refuses the write. */
export async function runTaskCreatedHooks(
  config: UserHooksConfig | undefined,
  call: { root: string; runId: string; texts: string[] },
  opts: { timeoutMs?: number } = {},
): Promise<StopHookResult> {
  const found = await hooksToRun(config, 'TaskCreated', call.root, null);
  if (!found) return { block: false };
  if ('changed' in found) return { block: false, notice: `${CHANGED_MESSAGE('TaskCreated')}; they did not run.` };
  const input = capStdin('TaskCreated', { tasks: call.texts.slice(0, 40), cwd: call.root, runId: call.runId }, { tasks: [], cwd: call.root, runId: call.runId });
  const notices: string[] = [];
  for (const entry of found.entries) {
    const timeoutMs = opts.timeoutMs ?? entry.timeoutMs ?? HOOK_TIMEOUT_MS;
    const result = await runShell(entry.command, call.root, input, timeoutMs, 'TaskCreated', OUTPUT_LIMIT_BYTES, entry.env);
    if (result.timedOut) notices.push(`TaskCreated hook timed out after ${Math.round(timeoutMs / 1000)} s, so it did not check this write.`);
    else if (result.error) notices.push(`TaskCreated hook could not start (${cleanText(result.error)}), so it did not check this write.`);
    else if (result.code === 0) {
      const decision = parseHookOutput(result.stdout);
      if (decision.decision === 'block') return { block: true, reason: decision.reason ?? 'A TaskCreated hook refused this task list.' };
    } else if (result.code === 2) {
      return { block: true, reason: cleanText(result.stderr || result.stdout) || 'A TaskCreated hook refused this task list.' };
    } else notices.push(`TaskCreated hook exited with code ${result.code ?? 'unknown'}, so it did not check this write.`);
  }
  return notices.length ? { block: false, notice: notices.join(' ') } : { block: false };
}

export async function runTeammateIdleHooks(
  config: UserHooksConfig | undefined,
  call: { root: string; runId: string; helper: string; role: string },
  opts: { timeoutMs?: number } = {},
): Promise<void> {
  await runSideEffectHooks(config, 'TeammateIdle', call.root, call.role, { helper: call.helper, role: call.role, cwd: call.root, runId: call.runId }, opts);
}

export async function runDirectoryAddedHooks(
  config: UserHooksConfig | undefined,
  call: { root: string; runId: string; path: string },
  opts: { timeoutMs?: number } = {},
): Promise<void> {
  await runSideEffectHooks(config, 'DirectoryAdded', call.root, call.path, { directory: call.path, cwd: call.root, runId: call.runId }, opts);
}

export async function runStopFailureHooks(
  config: UserHooksConfig | undefined,
  call: { root: string; runId: string; message: string },
  opts: { timeoutMs?: number } = {},
): Promise<void> {
  await runSideEffectHooks(config, 'StopFailure', call.root, null, { message: call.message.slice(0, 2_000), cwd: call.root, runId: call.runId }, opts);
}

export async function runInterruptHooks(
  config: UserHooksConfig | undefined,
  call: { root: string; runId: string },
  opts: { timeoutMs?: number } = {},
): Promise<void> {
  await runSideEffectHooks(config, 'Interrupt', call.root, null, { cwd: call.root, runId: call.runId }, opts);
}

/** Run InstructionsLoaded hooks after the project instructions are read. Printed text is added for the model. */
export async function runInstructionsLoadedHooks(
  config: UserHooksConfig | undefined,
  call: { root: string; runId: string; files: string[] },
  opts: { timeoutMs?: number } = {},
): Promise<PromptHookResult> {
  const found = await hooksToRun(config, 'InstructionsLoaded', call.root, null);
  if (!found) return { block: false };
  if ('changed' in found) return { block: false, notice: `${CHANGED_MESSAGE('InstructionsLoaded')}; they did not run.` };
  const input = capStdin('InstructionsLoaded', { files: call.files.slice(0, 40), cwd: call.root, runId: call.runId }, { files: [], cwd: call.root, runId: call.runId });
  const notices: string[] = [];
  const parts: string[] = [];
  for (const entry of found.entries) {
    const timeoutMs = opts.timeoutMs ?? entry.timeoutMs ?? HOOK_TIMEOUT_MS;
    const result = await runShell(entry.command, call.root, input, timeoutMs, 'InstructionsLoaded', PROMPT_CONTEXT_CHARS + 1, entry.env);
    if (result.timedOut) notices.push(`InstructionsLoaded hook timed out after ${Math.round(timeoutMs / 1000)} s, so it added nothing.`);
    else if (result.error) notices.push(`InstructionsLoaded hook could not start (${cleanText(result.error)}), so it added nothing.`);
    else if (result.code === 0) {
      const decision = parseHookOutput(result.stdout);
      if (decision.additionalContext) parts.push(decision.additionalContext);
      else if (!decision.decision && !decision.permissionDecision) {
        const text = stripControl(result.stdout).trim();
        if (text) parts.push(text.slice(0, PROMPT_CONTEXT_CHARS));
      }
    } else notices.push(`InstructionsLoaded hook exited with code ${result.code ?? 'unknown'}, so it added nothing.`);
  }
  const context = parts.join('\n').slice(0, PROMPT_CONTEXT_CHARS);
  return { block: false, ...(context ? { context } : {}), ...(notices.length ? { notice: notices.join(' ') } : {}) };
}

/** Run PreModelSwitch hooks when this conversation's model changes. Exit 2 or a block decision refuses the switch. */
export async function runPreModelSwitchHooks(
  config: UserHooksConfig | undefined,
  call: { root: string; runId: string; from: string; to: string },
  opts: { timeoutMs?: number } = {},
): Promise<StopHookResult> {
  const found = await hooksToRun(config, 'PreModelSwitch', call.root, null);
  if (!found) return { block: false };
  if ('changed' in found) return { block: false, notice: `${CHANGED_MESSAGE('PreModelSwitch')}; they did not run.` };
  const input = capStdin('PreModelSwitch', { from: call.from, to: call.to, cwd: call.root, runId: call.runId }, { from: call.from, to: call.to, cwd: call.root, runId: call.runId });
  const notices: string[] = [];
  for (const entry of found.entries) {
    const timeoutMs = opts.timeoutMs ?? entry.timeoutMs ?? HOOK_TIMEOUT_MS;
    const result = await runShell(entry.command, call.root, input, timeoutMs, 'PreModelSwitch', OUTPUT_LIMIT_BYTES, entry.env);
    if (result.timedOut) notices.push(`PreModelSwitch hook timed out after ${Math.round(timeoutMs / 1000)} s, so it did not check this switch.`);
    else if (result.error) notices.push(`PreModelSwitch hook could not start (${cleanText(result.error)}), so it did not check this switch.`);
    else if (result.code === 0) {
      const decision = parseHookOutput(result.stdout);
      if (decision.decision === 'block') return { block: true, reason: decision.reason ?? 'A PreModelSwitch hook refused this model.' };
    } else if (result.code === 2) {
      return { block: true, reason: cleanText(result.stderr || result.stdout) || 'A PreModelSwitch hook refused this model.' };
    } else notices.push(`PreModelSwitch hook exited with code ${result.code ?? 'unknown'}, so it did not check this switch.`);
  }
  return notices.length ? { block: false, notice: notices.join(' ') } : { block: false };
}

export async function runPostModelSwitchHooks(
  config: UserHooksConfig | undefined,
  call: { root: string; runId: string; from: string; to: string },
  opts: { timeoutMs?: number } = {},
): Promise<void> {
  await runSideEffectHooks(config, 'PostModelSwitch', call.root, null, { from: call.from, to: call.to, cwd: call.root, runId: call.runId }, opts);
}

export async function runMessageDisplayHooks(
  config: UserHooksConfig | undefined,
  call: { root: string; runId: string; message: string },
  opts: { timeoutMs?: number } = {},
): Promise<void> {
  await runSideEffectHooks(config, 'MessageDisplay', call.root, null, { message: call.message.slice(0, 2_000), cwd: call.root, runId: call.runId }, opts);
}

/** Run Elicitation hooks when a tool server asks a form question. Exit 2 or a block decision declines it. */
export async function runElicitationHooks(
  config: UserHooksConfig | undefined,
  call: { root: string; runId: string; server: string; message: string },
  opts: { timeoutMs?: number } = {},
): Promise<StopHookResult> {
  const found = await hooksToRun(config, 'Elicitation', call.root, call.server);
  if (!found) return { block: false };
  if ('changed' in found) return { block: false, notice: `${CHANGED_MESSAGE('Elicitation')}; they did not run.` };
  const input = capStdin('Elicitation', { server: call.server, message: call.message.slice(0, 2_000), cwd: call.root, runId: call.runId }, { server: call.server, message: '', cwd: call.root, runId: call.runId });
  const notices: string[] = [];
  for (const entry of found.entries) {
    const timeoutMs = opts.timeoutMs ?? entry.timeoutMs ?? HOOK_TIMEOUT_MS;
    const result = await runShell(entry.command, call.root, input, timeoutMs, 'Elicitation', OUTPUT_LIMIT_BYTES, entry.env);
    if (result.timedOut) notices.push(`Elicitation hook timed out after ${Math.round(timeoutMs / 1000)} s, so it did not check this question.`);
    else if (result.error) notices.push(`Elicitation hook could not start (${cleanText(result.error)}), so it did not check this question.`);
    else if (result.code === 0) {
      const decision = parseHookOutput(result.stdout);
      if (decision.decision === 'block') return { block: true, reason: decision.reason ?? 'An Elicitation hook declined this question.' };
    } else if (result.code === 2) {
      return { block: true, reason: cleanText(result.stderr || result.stdout) || 'An Elicitation hook declined this question.' };
    } else notices.push(`Elicitation hook exited with code ${result.code ?? 'unknown'}, so it did not check this question.`);
  }
  return notices.length ? { block: false, notice: notices.join(' ') } : { block: false };
}

const CONFIG_SOURCES: Record<string, string> = {
  '.claude/settings.json': 'project_settings',
  '.claude/settings.local.json': 'local_settings',
  '.agent/hooks.json': 'project_settings',
  '.mcp.json': 'project_settings',
};

/** The settings source a written path belongs to, or null when the file is not a settings file. */
export function configSourceOf(filePath: string): string | null {
  return CONFIG_SOURCES[filePath.replace(/\\/g, '/')] ?? null;
}

/** Run ConfigChange hooks after a settings file is written. Side effects only. */
export async function runConfigChangeHooks(
  config: UserHooksConfig | undefined,
  call: { root: string; runId: string; path: string },
  opts: { timeoutMs?: number } = {},
): Promise<void> {
  const source = configSourceOf(call.path);
  if (!source) return;
  await runSideEffectHooks(config, 'ConfigChange', call.root, source, { source, file_path: call.path, cwd: call.root, runId: call.runId }, opts);
}

export async function runElicitationResultHooks(
  config: UserHooksConfig | undefined,
  call: { root: string; runId: string; server: string; action: string },
  opts: { timeoutMs?: number } = {},
): Promise<void> {
  await runSideEffectHooks(config, 'ElicitationResult', call.root, call.server, { server: call.server, action: call.action, cwd: call.root, runId: call.runId }, opts);
}
