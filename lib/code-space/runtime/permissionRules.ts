import { AsyncLocalStorage } from 'node:async_hooks';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { projectStatePath } from '@/lib/code-space/projectStateDir';
import { analyzeShellCommand } from './shell/parse';
import { normalisedArgv, runnerPayload, shellPayload } from './shell/argv';

/**
 * Permission rules (parity audit, Claude Code): allow, ask and deny rules for one project, kept outside the repository.
 *
 * A rule is `Tool` or `Tool(specifier)`. `run_command(npm test:*)` matches the command `npm test` and anything after it;
 * `edit_file(src/**)` matches files under src; `fetch_url(domain:example.com)` matches that host and its subdomains.
 * Deny beats ask beats allow. A deny rule stops the call at every autonomy level. An ask rule makes the call ask first,
 * even at full access. An allow rule only lifts the approval the autonomy level asked for: the shell policy, protected
 * files, the sandbox escalation and the symlink checks keep asking, because they guard things a name cannot vouch for.
 * A compound command is allowed only when every part is allowed and denied when any part is denied, and a line the
 * parser cannot read is never allowed.
 */
export type RuleEffect = 'allow' | 'ask' | 'deny';
export interface RuleSet {
  allow: string[];
  ask: string[];
  deny: string[];
}
export interface ParsedRule {
  tool: string;
  specifier?: string;
}
export interface RuleVerdict {
  effect: RuleEffect;
  rule: string;
}

const MAX_RULES_PER_LIST = 500;
const MAX_RULE_LENGTH = 500;

export function parseRule(text: string): ParsedRule | null {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > MAX_RULE_LENGTH) return null;
  const open = trimmed.indexOf('(');
  if (open < 0) return /^[A-Za-z0-9_.:*-]+$/.test(trimmed) ? { tool: trimmed } : null;
  if (!trimmed.endsWith(')')) return null;
  const tool = trimmed.slice(0, open);
  if (!/^[A-Za-z0-9_.:*-]+$/.test(tool)) return null;
  const specifier = trimmed.slice(open + 1, -1);
  return specifier ? { tool, specifier } : { tool };
}

/** Claude Code's tool names, so a rule copied from there still works. */
const ALIASES: Record<string, string[]> = {
  Bash: ['run_command'],
  Read: ['read_file', 'list_files', 'glob', 'search_text'],
  Edit: ['edit_file', 'apply_patch', 'create_files', 'propose_patch', 'propose_edit_blocks'],
  Write: ['create_files', 'edit_file'],
  WebFetch: ['fetch_url'],
  WebSearch: ['web_search'],
};

/**
 * A deny or ask rule about changing a file covers every tool that changes one: `deny edit_file(.env)` must not leave
 * create_files free to write it. An allow rule stays with the tool it names.
 */
const FILE_CHANGERS = new Set(['edit_file', 'apply_patch', 'create_files', 'propose_patch', 'propose_edit_blocks']);

function toolMatches(ruleTool: string, name: string, effect: RuleEffect): boolean {
  if (ruleTool === name) return true;
  if (effect !== 'allow' && FILE_CHANGERS.has(ruleTool) && FILE_CHANGERS.has(name)) return true;
  if (ALIASES[ruleTool]?.includes(name)) return true;
  if (ruleTool.endsWith('*')) return name.startsWith(ruleTool.slice(0, -1));
  return false;
}

function globToRegExp(glob: string, ignoreCase = false): RegExp {
  let out = '';
  for (let i = 0; i < glob.length; i += 1) {
    const ch = glob[i]!;
    if (ch === '*' && glob[i + 1] === '*') {
      out += '.*';
      i += 1;
      if (glob[i + 1] === '/') i += 1;
    } else if (ch === '*') out += '[^/]*';
    else if (ch === '?') out += '[^/]';
    else out += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${out}$`, ignoreCase ? 'i' : '');
}

function matchesCommandText(specifier: string, command: string): boolean {
  const text = command.trim();
  if (specifier.endsWith(':*')) {
    const prefix = specifier.slice(0, -2).trim();
    return text === prefix || text.startsWith(`${prefix} `);
  }
  if (specifier.includes('*')) return globToRegExp(specifier).test(text);
  return text === specifier.trim();
}

/** The parts of a command line, or null when it cannot be read with certainty. */
function commandParts(line: string): string[] | null {
  const analysis = analyzeShellCommand(line);
  if (!analysis.ok || analysis.substitutions.length > 0) return null;
  const parts = analysis.commands.map((command) => command.argv.join(' ')).filter(Boolean);
  return parts.length ? parts : null;
}

/** A redirect that writes nowhere that matters: a descriptor copy (2>&1) or the bit bucket. */
function harmlessRedirect(redirect: { op: string; target: string }): boolean {
  return !/>/.test(redirect.op) || redirect.target.startsWith('&') || /^\d+$/.test(redirect.target) || redirect.target === '/dev/null';
}

function matchesCommand(specifier: string, effect: RuleEffect, line: string): boolean {
  if (effect === 'allow') {
    const parts = commandParts(line);
    // A pipe or redirect to a file changes what runs, so only whole simple commands qualify.
    if (!parts) return false;
    const analysis = analyzeShellCommand(line);
    if (analysis.commands.some((command) => command.redirects.some((redirect) => !harmlessRedirect(redirect)))) return false;
    return parts.every((part) => matchesCommandText(specifier, part));
  }
  // ask and deny: any part, any substitution, or the line as written, also with wrappers, variable prefixes and git's
  // global options taken off, so `git -C . push` and `env rm x` are the commands a rule about `git push` or `rm` means.
  if (matchesCommandText(specifier, line)) return true;
  return commandTexts(line, 0).some((text) => matchesCommandText(specifier, text));
}

const SUDO_VALUE_OPTIONS = new Set(['-u', '--user', '-g', '--group', '-h', '--host', '-p', '--prompt', '-C', '--close-from', '-D', '--chdir', '-r', '--role', '-t', '--type', '-T', '--command-timeout', '-U', '--other-user', '-a']);

/** The command `sudo` or `doas` runs, or null when the line starts neither. */
function withoutSudo(argv: string[]): string[] | null {
  const words = normalisedArgv(argv);
  if (words[0] !== 'sudo' && words[0] !== 'doas') return null;
  let i = 1;
  while (i < words.length && (words[i]!.startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]!))) {
    if (words[i] === '--') { i += 1; break; }
    i += SUDO_VALUE_OPTIONS.has(words[i]!) ? 2 : 1;
  }
  return i < words.length ? words.slice(i) : null;
}

const MAX_PAYLOAD_DEPTH = 4;

/**
 * Every command a line runs, as written and as it is meant: wrappers (`env -u X`, `timeout -s KILL 5`, `xargs`, `exec`) and
 * variable prefixes taken off, the program name in lower case, the command line a shell is given (`bash -c "…"`) and what
 * a package runner starts (`npx npm publish`) read in turn, and the contents of substitutions (QA2-07).
 */
function commandTexts(line: string, depth: number): string[] {
  if (depth > MAX_PAYLOAD_DEPTH) return [];
  const analysis = analyzeShellCommand(line);
  const argvs = [
    ...analysis.commands.map((command) => command.argv),
    ...analysis.substitutions.flatMap((inner) => analyzeShellCommand(inner).commands.map((command) => command.argv)),
  ];
  const texts: string[] = [...analysis.substitutions];
  for (const argv of argvs) {
    texts.push(argv.join(' '), normalisedArgv(argv).join(' '));
    // `sudo rm -rf src` is the `rm` a deny rule names.
    const asRoot = withoutSudo(argv);
    if (asRoot) texts.push(asRoot.join(' '), normalisedArgv(asRoot).join(' '));
    const payload = shellPayload(argv);
    if (payload) texts.push(...commandTexts(payload, depth + 1));
    const runner = runnerPayload(argv);
    if (runner) texts.push(runner.join(' '), normalisedArgv(runner).join(' '));
  }
  return texts.filter(Boolean);
}

const PATH_KEYS = ['path', 'filePath', 'file_path', 'file', 'target', 'destination', 'newPath', 'oldPath', 'fileName', 'filename', 'filepath'];

/** Every file path a call names, as written. */
function pathsOf(input: Record<string, unknown>): string[] {
  const found: string[] = [];
  const visit = (value: unknown, depth: number) => {
    if (depth > 3 || !value || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (PATH_KEYS.includes(key) && typeof item === 'string' && item) found.push(item);
      else if (typeof item === 'object') visit(item, depth + 1);
    }
  };
  visit(input, 0);
  return found;
}

/** A project-relative path, or null when it leaves the project. */
function relativeToRoot(file: string, root: string): string | null {
  const absolute = path.isAbsolute(file) ? path.normalize(file) : path.normalize(path.join(root, file));
  const relative = path.relative(root, absolute).replace(/\\/g, '/');
  if (relative.startsWith('..') || path.isAbsolute(relative)) return null;
  return relative || '.';
}

function matchesPath(specifier: string, file: string, root: string, ignoreCase: boolean): boolean {
  const relative = relativeToRoot(file, root);
  if (relative === null) return false;
  const pattern = specifier.replace(/^\.\//, '').replace(/^\//, '');
  const target = pattern.includes('/') ? relative : path.posix.basename(relative);
  return globToRegExp(pattern, ignoreCase).test(target);
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

const COMMAND_TOOLS = new Set(['run_command']);
const WEB_TOOLS = new Set(['fetch_url']);
const FILE_TOOLS = new Set([
  'read_file', 'edit_file', 'apply_patch', 'create_files', 'propose_patch', 'propose_edit_blocks', 'create_directory', 'list_files', 'glob', 'search_text',
]);

export function matchesRule(rule: ParsedRule, effect: RuleEffect, name: string, input: Record<string, unknown>, root: string): boolean {
  if (!toolMatches(rule.tool, name, effect)) return false;
  if (!rule.specifier) return true;
  if (COMMAND_TOOLS.has(name)) {
    const line = typeof input.command === 'string' ? input.command : '';
    return line ? matchesCommand(rule.specifier, effect, line) : false;
  }
  if (WEB_TOOLS.has(name)) {
    const match = /^domain:(.+)$/i.exec(rule.specifier);
    const url = typeof input.url === 'string' ? input.url : '';
    const host = url ? hostOf(url) : null;
    if (!match || !host) return false;
    const domain = match[1]!.trim().toLowerCase();
    return host === domain || host.endsWith(`.${domain}`);
  }
  if (FILE_TOOLS.has(name)) {
    const files = pathsOf(input);
    if (!files.length) return false;
    // A deny or ask rule protects a file, and the file system may treat `.ENV` as `.env` (APFS and NTFS do), so those ignore
    // case. An allow rule stays exact: on a case-sensitive file system `SRC/x` is another file than `src/x` (QA F7).
    if (effect === 'allow') return files.every((file) => matchesPath(rule.specifier!, file, root, false));
    return files.some((file) => matchesPath(rule.specifier!, file, root, true));
  }
  return false;
}

/** The winning rule for one call: deny, then ask, then allow; null when no rule applies. */
export function evaluateRules(rules: RuleSet, name: string, input: Record<string, unknown>, root: string): RuleVerdict | null {
  for (const effect of ['deny', 'ask', 'allow'] as const) {
    for (const text of rules[effect]) {
      const parsed = parseRule(text);
      if (parsed && matchesRule(parsed, effect, name, input, root)) return { effect, rule: text };
    }
  }
  return null;
}

/** Tools whose approval is about the call itself. Trust, MCP-server and memory prompts are answered another way. */
export function isRuleOfferable(name: string): boolean {
  return !/^(propose_memory_update|workspace_trust|mcp_server_approval)/.test(name) && !name.startsWith('__');
}

const RUNNERS = new Set(['npm', 'pnpm', 'yarn', 'bun', 'cargo', 'go', 'make']);
const READ_ONLY_GIT = new Set(['status', 'diff', 'log', 'show']);

/** The rule "always allow" saves for a call: a prefix for a plain project script, otherwise exactly what ran. */
export function suggestRuleFor(name: string, input: Record<string, unknown>, root: string): string {
  if (name === 'run_command') {
    const line = typeof input.command === 'string' ? input.command.trim() : '';
    const analysis = analyzeShellCommand(line);
    if (analysis.ok && analysis.commands.length === 1 && analysis.substitutions.length === 0 && !analysis.background) {
      const argv = analysis.commands[0]!.argv;
      const bin = argv[0] ?? '';
      const sub = argv[1] ?? '';
      const plain = (word: string) => /^[A-Za-z0-9:_-]+$/.test(word);
      if (RUNNERS.has(bin) && plain(sub)) {
        const third = argv[2] ?? '';
        if (sub === 'run' && plain(third)) return `run_command(${bin} run ${third}:*)`;
        return `run_command(${bin} ${sub}:*)`;
      }
      if (bin === 'git' && READ_ONLY_GIT.has(sub)) return `run_command(git ${sub}:*)`;
    }
    return `run_command(${line})`;
  }
  if (WEB_TOOLS.has(name)) {
    const host = typeof input.url === 'string' ? hostOf(input.url) : null;
    return host ? `${name}(domain:${host})` : name;
  }
  if (FILE_TOOLS.has(name)) {
    const files = pathsOf(input).map((file) => relativeToRoot(file, root)).filter((file): file is string => Boolean(file));
    if (files.length === 1) return `${name}(${files[0]})`;
  }
  return name;
}

// ---- storage -----------------------------------------------------------------------------------------------------

export function rulesFile(root: string): string {
  return projectStatePath(root, 'permissions', 'rules.json');
}

function clean(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const text = item.trim();
    if (parseRule(text)) seen.add(text);
  }
  return [...seen];
}

const cache = new Map<string, { mtimeMs: number; rules: RuleSet }>();

export async function loadRules(root: string): Promise<RuleSet> {
  if (!root) return { allow: [], ask: [], deny: [] };
  const file = rulesFile(root);
  try {
    const info = await fs.stat(file);
    const cached = cache.get(file);
    if (cached && cached.mtimeMs === info.mtimeMs) return cached.rules;
    const raw = JSON.parse(await fs.readFile(file, 'utf8')) as Record<string, unknown>;
    const rules: RuleSet = { allow: clean(raw.allow), ask: clean(raw.ask), deny: clean(raw.deny) };
    cache.set(file, { mtimeMs: info.mtimeMs, rules });
    return rules;
  } catch {
    return { allow: [], ask: [], deny: [] };
  }
}

export async function saveRules(root: string, rules: RuleSet): Promise<RuleSet> {
  for (const list of [rules.allow, rules.ask, rules.deny]) {
    if (list.length > MAX_RULES_PER_LIST) throw new Error(`Too many rules: at most ${MAX_RULES_PER_LIST} in each list.`);
  }
  const next: RuleSet = { allow: clean(rules.allow), ask: clean(rules.ask), deny: clean(rules.deny) };
  const file = rulesFile(root);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(temp, JSON.stringify({ version: 1, ...next }, null, 2), { mode: 0o600 });
  await fs.rename(temp, file);
  cache.delete(file);
  return next;
}

export async function addAllowRule(root: string, rule: string): Promise<RuleSet> {
  if (!parseRule(rule)) throw new Error('That is not a valid permission rule.');
  const current = await loadRules(root);
  if (current.allow.includes(rule)) return current;
  return saveRules(root, { ...current, allow: [...current.allow, rule] });
}

/** Set while a call that an allow rule covers runs, so the decision it asks of the autonomy level is already answered. */
export const ruleScope = new AsyncLocalStorage<{ allowed: boolean }>();
