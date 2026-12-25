import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { redactSecretText } from '../../security/secrets';
import { projectStatePath } from '../projectStateDir';
import { writeFileAtomic } from './atomicWrite';
import { PROJECT_AGENT_DIR, parseAgentFile } from './customAgents';
import { COMMAND_NAME_PATTERN, MAX_COMMANDS_PER_ORIGIN, PROJECT_COMMAND_DIR, parseCommandFile } from './customCommands';
import { parseMcpConfig } from './mcp/configFile';
import { MCP_SERVER_NAME_PATTERN } from './mcpApproval';
import { MAX_SKILLS_PER_ORIGIN, MAX_SKILL_FOLDER_ENTRIES, PROJECT_SKILL_DIR, readSkillFileBounded } from './skillLoader';
import { isSecretFilePath } from './repoMap';
import { SKILL_NAME_PATTERN, indexDescription, parseSkillDocument } from './skillFormat';

/**
 * Imports skills, custom agents, slash commands and MCP servers that Claude Code, Codex or Cursor already set up.
 *
 * Scan and import are both read-only with respect to the other tools' folders. A scan returns names, paths and short
 * descriptions only. An import re-scans on the server and writes only the items the person ticked, so the browser never
 * sends content back. Nothing is overwritten: a name clash is skipped unless the person asks to replace, and then the
 * old copy goes to a backup folder outside the repository. Credentials are never copied. MCP values become empty
 * strings, and each name the person must fill in is listed. Imported text is data: nothing here runs a process.
 */

export type ImportKind = 'skill' | 'agent' | 'command' | 'mcp';
export type ImportScope = 'project' | 'user';
export type SourceTool = 'claude' | 'codex' | 'cursor';

export interface McpSummary {
  transport: 'stdio' | 'http';
  /** The program path, or the address without its query string or credentials. */
  target: string;
  /** Arguments as they will be written. A value that looked secret is shown as <NAME>. */
  args: string[];
  /** Variable and header names the person must set in mcp.json before the server can work. */
  setNames: string[];
}

export interface ImportCandidate {
  id: string;
  kind: ImportKind;
  name: string;
  sourceTool: SourceTool;
  /** project: the repository's Codoptic folders. user: the person's own folders under ~/.codoptic. */
  scope: ImportScope;
  /** Where it was found, relative to the project or to ~ (never an absolute path). */
  sourcePath: string;
  description: string;
  /** Codoptic already has an item with this name in the place it would be imported to. */
  exists: boolean;
  /** Why this item cannot be imported. Absent when it can. */
  problem?: string;
  notes: string[];
  mcp?: McpSummary;
}

interface ScannedItem {
  candidate: ImportCandidate;
  /** Text to write for a skill, agent or command. Never sent to the browser. */
  content?: string;
  /** A skill's other text files, copied beside its SKILL.md. Never sent to the browser. */
  extraFiles?: Array<{ name: string; content: string }>;
  /** The MCP entry to write, with every value blanked. Never sent to the browser. */
  mcpEntry?: Record<string, unknown>;
}

export interface ScanOptions {
  root: string;
  includeHome: boolean;
  homeDir?: string;
}

export interface ScanResult {
  items: ScannedItem[];
  findings: string[];
}

export interface ImportSelection {
  id: string;
  replace?: boolean;
}

export interface ImportOutcome {
  id: string;
  name: string;
  kind?: ImportKind;
  status: 'imported' | 'replaced' | 'skipped';
  reason?: string;
  /** Folder where the old copy was kept, when one was replaced. */
  backup?: string;
  notes: string[];
}

export interface ImportResult {
  outcomes: ImportOutcome[];
  findings: string[];
}

interface Targets {
  skills: string;
  agents: string;
  commands: string;
  mcp: string;
}

/** Where each kind of item is written for one scope. Project items go in the repository's Codoptic folders. */
export function importTargets(scope: ImportScope, root: string, homeDir: string): Targets {
  if (scope === 'project') {
    return {
      skills: path.join(root, PROJECT_SKILL_DIR),
      agents: path.join(root, PROJECT_AGENT_DIR),
      commands: path.join(root, PROJECT_COMMAND_DIR),
      mcp: path.join(root, 'mcp.json'),
    };
  }
  const codoptic = path.join(homeDir, '.codoptic');
  return {
    skills: path.join(codoptic, 'skills'),
    agents: path.join(codoptic, 'agents'),
    commands: path.join(codoptic, 'commands'),
    mcp: path.join(codoptic, 'mcp.json'),
  };
}

type EntryKind = 'missing' | 'dir' | 'file' | 'other';

/** lstat, so a symlink is reported as 'other' and never followed. */
async function entryKind(target: string): Promise<EntryKind> {
  try {
    const stat = await fs.lstat(target);
    if (stat.isDirectory()) return 'dir';
    if (stat.isFile()) return 'file';
    return 'other';
  } catch {
    return 'missing';
  }
}

async function readdirSorted(dir: string) {
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    return entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  } catch {
    return [];
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

// ---- Secret handling -------------------------------------------------------------------------------------------

/** Credential shapes from well-known providers. Used to scrub copied text and displayed strings, never to decide intent. */
const KEY_SHAPES: RegExp[] = [
  /\b(?:sk|pk|ghp|gho|ghs|ghu|ghr)[-_][A-Za-z0-9_-]{16,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /\bya29\.[A-Za-z0-9_-]{20,}/g,
];
export const SECRET_REMOVED = '[secret removed on import]';

/** Removes known credential shapes and returns how many were removed. */
export function scrubSecrets(text: string): { text: string; removed: number } {
  // redactSecretText already replaces known shapes and env values with [REDACTED]; count those and use our marker.
  let out = redactSecretText(text);
  let removed = out.split('[REDACTED]').length - 1;
  out = out.split('[REDACTED]').join(SECRET_REMOVED);
  for (const shape of KEY_SHAPES) {
    out = out.replace(shape, () => {
      removed += 1;
      return SECRET_REMOVED;
    });
  }
  return { text: out, removed };
}

/** A value that is safe to show: scrubbed, one line, and short. */
function safeText(text: string, max = 400): string {
  // eslint-disable-next-line no-control-regex
  const flat = scrubSecrets(text).text.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 3)}...` : flat;
}

/** Shape-based check for an argument or URL part that holds a value rather than a plain word. */
function looksSecret(value: string): boolean {
  if (/^[a-z][a-z0-9+.-]*:\/\/[^/\s@]+@/i.test(value)) return true;
  if (/^bearer\s/i.test(value)) return true;
  if (/^(sk|pk|ghp|gho|github_pat|xox[abprs]|AKIA|AIza|ya29|eyJ)[-_A-Za-z0-9.]{8,}$/.test(value)) return true;
  return value.length >= 32 && /[A-Za-z]/.test(value) && /\d/.test(value) && /^[A-Za-z0-9_.+=-]+$/.test(value);
}

/** A flag name that says it takes a secret, such as --api-key or --token. */
function isSecretFlag(arg: string): boolean {
  return arg.startsWith('-') && /(token|key|secret|passw|credential|auth)/i.test(arg.replace(/^-+/, ''));
}

function variableName(flag: string): string {
  return flag.replace(/^-+/, '').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').toUpperCase();
}

/** Replaces each value that looks secret with <NAME>, and returns the names the person must set. */
function sanitiseArgs(serverName: string, args: string[]): { args: string[]; setNames: string[] } {
  const out: string[] = [];
  const setNames: string[] = [];
  const prefix = serverName.replace(/-/g, '_').toUpperCase();
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] as string;
    const assignment = /^(--?[A-Za-z][\w-]*)=(.*)$/.exec(arg);
    if (assignment && isSecretFlag(assignment[1] as string) && assignment[2]) {
      const name = variableName(assignment[1] as string);
      setNames.push(name);
      out.push(`${assignment[1]}=<${name}>`);
      continue;
    }
    if (isSecretFlag(arg) && index + 1 < args.length) {
      const name = variableName(arg);
      setNames.push(name);
      out.push(arg, `<${name}>`);
      index += 1;
      continue;
    }
    if (looksSecret(arg)) {
      const name = `${prefix}_ARG_${index + 1}`;
      setNames.push(name);
      out.push(`<${name}>`);
      continue;
    }
    out.push(arg);
  }
  return { args: out, setNames: [...new Set(setNames)] };
}

// ---- One MCP server ---------------------------------------------------------------------------------------------

type PlannedMcp =
  | { ok: true; entry: Record<string, unknown>; summary: McpSummary; description: string; notes: string[] }
  | { ok: false; reason: string };

/** Turns one Claude Code, Cursor or Codex server entry into a Codoptic entry with every value blanked. */
export function planMcpServer(name: string, raw: unknown): PlannedMcp {
  if (!MCP_SERVER_NAME_PATTERN.test(name)) {
    return { ok: false, reason: 'the server name must be lowercase letters, digits and hyphens, starting with a letter (Codoptic does not allow underscores)' };
  }
  if (!isObject(raw)) return { ok: false, reason: 'the server entry is not an object' };
  const type = typeof raw.type === 'string' ? raw.type : undefined;
  const notes: string[] = [];
  if (typeof raw.url === 'string') {
    if (type && type !== 'http' && type !== 'streamable-http') {
      return { ok: false, reason: `transport "${type}" is not supported; Codoptic reads stdio and https servers` };
    }
    let url: URL;
    try {
      url = new URL(raw.url);
    } catch {
      return { ok: false, reason: 'the address is not a valid URL' };
    }
    if (url.protocol !== 'https:') return { ok: false, reason: 'the address must use https' };
    const setNames: string[] = [];
    const parts = url.pathname.split('/').map((part, index) => {
      if (!looksSecret(part)) return part;
      const variable = `${name.replace(/-/g, '_').toUpperCase()}_URL_PART_${index}`;
      setNames.push(variable);
      return `<${variable}>`;
    });
    if (url.search) notes.push('The query string was left out. Add back any values it needs in mcp.json.');
    const address = `${url.origin}${parts.join('/')}`;
    const headerNames = isObject(raw.headers) ? Object.keys(raw.headers) : [];
    setNames.push(...headerNames);
    return {
      ok: true,
      entry: { url: address, headers: Object.fromEntries(headerNames.map((header) => [header, ''])) },
      summary: { transport: 'http', target: address, args: [], setNames: [...new Set(setNames)] },
      description: 'Remote server, reached over https',
      notes,
    };
  }
  if (typeof raw.command === 'string') {
    if (type && type !== 'stdio') return { ok: false, reason: `transport "${type}" is not supported; Codoptic reads stdio and https servers` };
    const rawArgs = raw.args === undefined ? [] : raw.args;
    if (!Array.isArray(rawArgs) || !rawArgs.every((item) => typeof item === 'string')) return { ok: false, reason: 'the args must be a list of text values' };
    const sanitised = sanitiseArgs(name, rawArgs as string[]);
    const envKeys = isObject(raw.env) ? Object.keys(raw.env) : [];
    return {
      ok: true,
      entry: { command: raw.command, args: sanitised.args, env: Object.fromEntries(envKeys.map((key) => [key, ''])) },
      summary: { transport: 'stdio', target: raw.command, args: sanitised.args, setNames: [...new Set([...sanitised.setNames, ...envKeys])] },
      description: 'Runs a local command',
      notes,
    };
  }
  return { ok: false, reason: 'the entry has neither a command nor a url' };
}

// ---- Scanning ---------------------------------------------------------------------------------------------------

function candidateId(scope: ImportScope, kind: ImportKind, sourcePath: string, name: string): string {
  return createHash('sha256').update(`${scope}|${kind}|${sourcePath}|${name}`).digest('hex').slice(0, 24);
}

function makeCandidate(
  fields: { scope: ImportScope; kind: ImportKind; name: string; sourceTool: SourceTool; sourcePath: string; description?: string; problem?: string; notes?: string[]; mcp?: McpSummary },
  exists: boolean,
): ImportCandidate {
  return {
    id: candidateId(fields.scope, fields.kind, fields.sourcePath, fields.name),
    kind: fields.kind,
    name: safeText(fields.name, 64),
    sourceTool: fields.sourceTool,
    scope: fields.scope,
    sourcePath: safeText(fields.sourcePath, 200),
    description: safeText(fields.description ?? ''),
    exists,
    ...(fields.problem ? { problem: safeText(fields.problem, 300) } : {}),
    notes: (fields.notes ?? []).map((note) => safeText(note, 300)),
    ...(fields.mcp ? { mcp: { ...fields.mcp, target: safeText(fields.mcp.target, 300), args: fields.mcp.args.map((arg) => safeText(arg, 200)) } } : {}),
  };
}

async function existingMcpNames(file: string): Promise<Set<string>> {
  const current = await readMcpObject(file);
  return current.ok && current.servers ? new Set(Object.keys(current.servers)) : new Set();
}

/** Reads a Codoptic mcp.json without following a symlink. A missing file is an empty configuration. */
async function readMcpObject(file: string): Promise<{ ok: true; doc: Record<string, unknown>; servers: Record<string, unknown> | null } | { ok: false; reason: string }> {
  const kind = await entryKind(file);
  if (kind === 'missing') return { ok: true, doc: {}, servers: null };
  if (kind !== 'file') return { ok: false, reason: 'mcp.json is a symlink or not a regular file, so it was not touched' };
  const read = await readSkillFileBounded(file);
  if (!read.ok) return { ok: false, reason: `mcp.json ${read.reason}` };
  let doc: unknown;
  try {
    doc = JSON.parse(read.text);
  } catch {
    return { ok: false, reason: 'mcp.json is not valid JSON; fix it first' };
  }
  if (!isObject(doc)) return { ok: false, reason: 'mcp.json must hold a JSON object' };
  if (doc.mcpServers === undefined) return { ok: true, doc, servers: null };
  if (!isObject(doc.mcpServers)) return { ok: false, reason: 'mcp.json has no "mcpServers" object; fix it first' };
  return { ok: true, doc, servers: doc.mcpServers };
}

/** Other text files a skill may carry. The loader reads a skill folder only when it is flat, so subfolders are not copied. */
const MAX_EXTRA_SKILL_BYTES = 256 * 1024;
const SAFE_FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/**
 * The other files in a skill folder that are copied with it: flat, plain text, within the loader's entry limit and a total
 * size limit. Symlinks, hard links, hidden files, secret-looking names and binary files are not copied, and each is named in
 * the notes. Nothing is made executable (the copy is written without an execute bit).
 */
async function scanSkillExtras(folder: string, skillName: string): Promise<{ files: Array<{ name: string; content: string }>; notes: string[] }> {
  const files: Array<{ name: string; content: string }> = [];
  const skipped: string[] = [];
  let subfolders = 0;
  let bytes = 0;
  for (const entry of await readdirSorted(folder)) {
    if (entry.name === 'SKILL.md') continue;
    const full = path.join(folder, entry.name);
    const stat = await fs.lstat(full).catch(() => null);
    if (!stat) continue;
    if (stat.isDirectory()) {
      subfolders += 1;
      continue;
    }
    if (isSecretFilePath(`${skillName}/${entry.name}`)) {
      skipped.push(`${entry.name} (looks like a secret, so it is refused)`);
      continue;
    }
    if (!SAFE_FILE_NAME.test(entry.name) || entry.name.startsWith('.')) {
      skipped.push(`${entry.name} (not a plain file name)`);
      continue;
    }
    if (stat.isSymbolicLink()) {
      skipped.push(`${entry.name} (a symlink, not followed)`);
      continue;
    }
    if (!stat.isFile() || stat.nlink > 1) {
      skipped.push(`${entry.name} (not a plain file)`);
      continue;
    }
    if (files.length >= MAX_SKILL_FOLDER_ENTRIES - 1) {
      skipped.push(`${entry.name} (over the ${MAX_SKILL_FOLDER_ENTRIES - 1}-file limit)`);
      continue;
    }
    const read = await readSkillFileBounded(full);
    if (!read.ok) {
      skipped.push(`${entry.name} (${read.reason})`);
      continue;
    }
    const size = Buffer.byteLength(read.text, 'utf8');
    if (bytes + size > MAX_EXTRA_SKILL_BYTES) {
      skipped.push(`${entry.name} (over the ${MAX_EXTRA_SKILL_BYTES / 1024} KB total limit)`);
      continue;
    }
    bytes += size;
    files.push({ name: entry.name, content: read.text });
  }
  const notes: string[] = [];
  if (files.length) notes.push(`Also copied: ${files.map((file) => file.name).join(', ')}, as plain text and not executable.`);
  if (subfolders) notes.push(`${subfolders} subfolder${subfolders === 1 ? ' is' : 's are'} not copied: Codoptic loads a skill only when its folder is flat.`);
  if (skipped.length) notes.push(`Not copied: ${skipped.join('; ')}.`);
  return { files, notes };
}

async function scanSkillFolder(dir: string, display: string, scope: ImportScope, tool: SourceTool, targets: Targets, findings: string[], items: ScannedItem[]) {
  const kind = await entryKind(dir);
  if (kind === 'missing') return;
  if (kind !== 'dir') {
    findings.push(`${display}: not a real folder (a symlink is refused)`);
    return;
  }
  let taken = 0;
  for (const entry of await readdirSorted(dir)) {
    if (entry.name.startsWith('.') || entry.name.startsWith('_')) continue;
    const sourcePath = `${display}/${entry.name}/SKILL.md`;
    if (!entry.isDirectory()) {
      findings.push(`${display}/${entry.name}: not a skill folder, so it is skipped`);
      continue;
    }
    if (taken >= MAX_SKILLS_PER_ORIGIN) {
      findings.push(`${display}: more than ${MAX_SKILLS_PER_ORIGIN} skills; the rest are skipped`);
      break;
    }
    taken += 1;
    const folder = path.join(dir, entry.name);
    const extra = await scanSkillExtras(folder, entry.name);
    const fail = async (problem: string) => {
      items.push({ candidate: makeCandidate({ scope, kind: 'skill', name: entry.name, sourceTool: tool, sourcePath, problem }, await skillExists(targets, entry.name)) });
    };
    if (!SKILL_NAME_PATTERN.test(entry.name)) {
      await fail('the folder name is not a valid skill name (lowercase letters, digits and hyphens, starting with a letter)');
      continue;
    }
    const read = await readSkillFileBounded(path.join(folder, 'SKILL.md'));
    if (!read.ok) {
      await fail(`SKILL.md ${read.reason}`);
      continue;
    }
    const parsed = parseSkillDocument(read.text);
    if (!parsed.ok) {
      await fail(parsed.reason);
      continue;
    }
    if (parsed.name !== entry.name) {
      await fail(`the name "${parsed.name}" in SKILL.md does not match the folder name`);
      continue;
    }
    items.push({
      candidate: makeCandidate({ scope, kind: 'skill', name: entry.name, sourceTool: tool, sourcePath, description: indexDescription(parsed.description), notes: extra.notes }, await skillExists(targets, entry.name)),
      content: read.text,
      extraFiles: extra.files,
    });
  }
}

async function skillExists(targets: Targets, name: string): Promise<boolean> {
  return (await entryKind(path.join(targets.skills, name))) !== 'missing';
}

/**
 * Claude Code's tool names and the Codoptic tools that do the same job. A name with a limit, such as Bash(git:*), has no
 * equivalent here: Codoptic cannot keep the limit, so the tool is left out rather than granted whole.
 */
const CLAUDE_TOOL_EQUIVALENTS = new Map<string, string[]>([
  ['Read', ['read_file']],
  ['Grep', ['search_text']],
  ['Glob', ['glob']],
  ['LS', ['list_files']],
  ['Edit', ['edit_file']],
  ['MultiEdit', ['edit_file']],
  ['Write', ['create_files']],
  ['Bash', ['run_command']],
  ['WebSearch', ['web_search']],
  ['WebFetch', ['fetch_url']],
  ['TodoWrite', ['todo_write']],
]);
const CODOPTIC_WRITE_TOOLS = new Set(['edit_file', 'create_files', 'run_command']);
/** Claude Code's model aliases. Codoptic has no such names, so the helper uses the run's own model instead. */
const CLAUDE_MODEL_ALIASES = new Set(['sonnet', 'opus', 'haiku', 'inherit']);

function unquoteValue(value: string): string {
  const quote = value[0];
  return (quote === '"' || quote === "'") && value.length >= 2 && value.endsWith(quote) ? value.slice(1, -1) : value;
}

/** Splits a tools value on commas that are not inside a limit such as Bash(git:*, npm:*). */
function splitToolNames(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of text) {
    if (ch === '(') depth += 1;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    if (ch === ',' && depth === 0) {
      parts.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  parts.push(current);
  return parts.map((part) => unquoteValue(part.trim())).filter(Boolean);
}

/**
 * Rewrites a Claude Code agent's frontmatter so Codoptic can read it: its tools become Codoptic tool names (or none), and a
 * Claude model alias is dropped. An agent is never given more than its tools allowed: a tool with no equivalent is left out and
 * named in the notes, and an agent with no equivalent at all gets no tools. Files without a tools list are returned unchanged.
 */
export function convertClaudeAgentFile(text: string): { text: string; notes: string[] } {
  const normalised = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (!normalised.startsWith('---\n')) return { text, notes: [] };
  const lines = normalised.split('\n');
  const close = lines.indexOf('---', 1);
  if (close < 0) return { text, notes: [] };
  const out: string[] = [lines[0] as string];
  const notes: string[] = [];
  let rewritten = false;
  for (let index = 1; index < close; index += 1) {
    const line = lines[index] ?? '';
    const tools = /^tools:\s*(.*)$/.exec(line);
    if (tools) {
      // Either inline ("tools: Read, Grep" or "[Read, Grep]") or a block list of "  - Read" lines below it.
      let names: string[];
      const inline = (tools[1] ?? '').trim();
      if (inline) {
        names = splitToolNames(inline.replace(/^\[/, '').replace(/\]$/, ''));
      } else {
        names = [];
        while (index + 1 < close) {
          const item = /^\s+-\s*(.*)$/.exec(lines[index + 1] ?? '');
          if (!item) break;
          names.push(unquoteValue((item[1] ?? '').trim()));
          index += 1;
        }
      }
      const mapped: string[] = [];
      const pairs: string[] = [];
      const left: string[] = [];
      for (const name of names) {
        const equivalents = /^[A-Za-z]+$/.test(name) ? CLAUDE_TOOL_EQUIVALENTS.get(name) : undefined;
        if (!equivalents) {
          left.push(name);
          continue;
        }
        pairs.push(`${name} to ${equivalents.join(', ')}`);
        for (const equivalent of equivalents) if (!mapped.includes(equivalent)) mapped.push(equivalent);
      }
      out.push(`tools: ${mapped.length ? mapped.join(', ') : 'none'}`);
      rewritten = true;
      if (pairs.length) notes.push(`Tools mapped to Codoptic: ${pairs.join('; ')}.`);
      if (left.length) notes.push(`Left out, with no Codoptic equivalent: ${left.join(', ')}.`);
      if (!mapped.length) notes.push('None of its tools has a Codoptic equivalent, so it is imported with no tools: it can only report back. Give it tools by hand if it needs them.');
      else if (!mapped.some((tool) => CODOPTIC_WRITE_TOOLS.has(tool))) notes.push('Imported read-only.');
      else notes.push('It can change files only in its own worktree, and its changes come back on a branch.');
      continue;
    }
    const model = /^model:\s*(.*)$/.exec(line);
    if (model && CLAUDE_MODEL_ALIASES.has(unquoteValue((model[1] ?? '').trim()))) {
      notes.push(`Model "${unquoteValue((model[1] ?? '').trim())}" is a Claude model name, so the helper uses the run's model.`);
      continue;
    }
    out.push(line);
  }
  if (!rewritten && notes.length === 0) return { text, notes };
  out.push(...lines.slice(close));
  return { text: out.join('\n'), notes };
}

async function scanMarkdownFolder(
  kind: 'agent' | 'command',
  dir: string,
  display: string,
  scope: ImportScope,
  tool: SourceTool,
  targets: Targets,
  findings: string[],
  items: ScannedItem[],
) {
  const folderKind = await entryKind(dir);
  if (folderKind === 'missing') return;
  if (folderKind !== 'dir') {
    findings.push(`${display}: not a real folder (a symlink is refused)`);
    return;
  }
  let taken = 0;
  for (const entry of await readdirSorted(dir)) {
    if (entry.isDirectory()) {
      findings.push(`${display}/${entry.name}: subfolders are not imported`);
      continue;
    }
    if (!entry.name.toLowerCase().endsWith('.md')) continue;
    if (taken >= MAX_COMMANDS_PER_ORIGIN) {
      findings.push(`${display}: more than ${MAX_COMMANDS_PER_ORIGIN} items; the rest are skipped`);
      break;
    }
    taken += 1;
    const name = entry.name.slice(0, -3);
    const sourcePath = `${display}/${entry.name}`;
    const targetDir = kind === 'agent' ? targets.agents : targets.commands;
    const exists = (await entryKind(path.join(targetDir, `${name}.md`))) !== 'missing';
    const fail = (problem: string) => items.push({ candidate: makeCandidate({ scope, kind, name, sourceTool: tool, sourcePath, problem }, exists) });
    if (!COMMAND_NAME_PATTERN.test(name)) {
      fail('the file name is not a valid name (lowercase letters, digits and hyphens, starting with a letter)');
      continue;
    }
    const read = await readSkillFileBounded(path.join(dir, entry.name));
    if (!read.ok) {
      fail(read.reason);
      continue;
    }
    // A Claude Code agent names its tools in its own words (Read, Bash(git:*)); they are mapped before the file is read.
    const converted = kind === 'agent' ? convertClaudeAgentFile(read.text) : { text: read.text, notes: [] as string[] };
    const parsed = kind === 'agent' ? parseAgentFile(converted.text) : parseCommandFile(read.text);
    if (!parsed.ok) {
      fail(kind === 'agent' ? `Codoptic cannot read this agent file: ${parsed.reason}` : parsed.reason);
      continue;
    }
    items.push({
      candidate: makeCandidate({ scope, kind, name, sourceTool: tool, sourcePath, description: parsed.description, notes: converted.notes }, exists),
      content: converted.text,
    });
  }
}

async function scanMcpFile(file: string, display: string, scope: ImportScope, tool: SourceTool, targets: Targets, findings: string[], items: ScannedItem[]) {
  const kind = await entryKind(file);
  if (kind === 'missing') return;
  if (kind !== 'file') {
    findings.push(`${display}: not a regular file (a symlink is refused)`);
    return;
  }
  const read = await readSkillFileBounded(file);
  if (!read.ok) {
    findings.push(`${display}: ${read.reason}`);
    return;
  }
  let doc: unknown;
  try {
    doc = JSON.parse(read.text);
  } catch {
    findings.push(`${display}: is not valid JSON, so its servers are not listed`);
    return;
  }
  if (!isObject(doc) || !isObject(doc.mcpServers)) {
    findings.push(`${display}: has no "mcpServers" object`);
    return;
  }
  const existing = await existingMcpNames(targets.mcp);
  for (const [name, raw] of Object.entries(doc.mcpServers)) {
    const sourcePath = `${display} (server "${safeText(name, 40)}")`;
    const exists = existing.has(name);
    const planned = planMcpServer(name, raw);
    if (!planned.ok) {
      items.push({ candidate: makeCandidate({ scope, kind: 'mcp', name, sourceTool: tool, sourcePath, problem: planned.reason }, exists) });
      continue;
    }
    // The entry must pass the same parser Codoptic uses to start servers, or it is not offered.
    const check = parseMcpConfig(JSON.stringify({ mcpServers: { [name]: planned.entry } }), scope);
    if (!check.ok) {
      items.push({ candidate: makeCandidate({ scope, kind: 'mcp', name, sourceTool: tool, sourcePath, problem: check.reason }, exists) });
      continue;
    }
    items.push({
      candidate: makeCandidate({ scope, kind: 'mcp', name, sourceTool: tool, sourcePath, description: planned.description, notes: planned.notes, mcp: planned.summary }, exists),
      mcpEntry: planned.entry,
    });
  }
}

/**
 * Finds the items other tools set up. Only the known paths are opened, each without following a symlink and within a
 * size limit. Credential files such as auth.json or .env are never on that list, so they are never opened.
 */
export async function scanAgentSetup(options: ScanOptions): Promise<ScanResult> {
  const homeDir = options.homeDir ?? os.homedir();
  const findings: string[] = [];
  const items: ScannedItem[] = [];
  const scopes: Array<{ scope: ImportScope; base: string; prefix: string }> = [{ scope: 'project', base: options.root, prefix: '' }];
  if (options.includeHome) scopes.push({ scope: 'user', base: homeDir, prefix: '~/' });

  for (const source of scopes) {
    const targets = importTargets(source.scope, options.root, homeDir);
    const p = source.prefix;
    await scanSkillFolder(path.join(source.base, '.claude', 'skills'), `${p}.claude/skills`, source.scope, 'claude', targets, findings, items);
    await scanMarkdownFolder('agent', path.join(source.base, '.claude', 'agents'), `${p}.claude/agents`, source.scope, 'claude', targets, findings, items);
    await scanMarkdownFolder('command', path.join(source.base, '.claude', 'commands'), `${p}.claude/commands`, source.scope, 'claude', targets, findings, items);
    if (source.scope === 'project') {
      await scanMcpFile(path.join(source.base, '.mcp.json'), '.mcp.json', 'project', 'claude', targets, findings, items);
    }
    await scanMcpFile(path.join(source.base, '.cursor', 'mcp.json'), `${p}.cursor/mcp.json`, source.scope, 'cursor', targets, findings, items);
    await scanSkillFolder(path.join(source.base, '.codex', 'skills'), `${p}.codex/skills`, source.scope, 'codex', targets, findings, items);
    if ((await entryKind(path.join(source.base, '.codex', 'config.toml'))) !== 'missing') {
      findings.push(`${p}.codex/config.toml: Codoptic cannot read TOML yet, so the MCP servers in it are not listed`);
    }
    if (source.scope === 'user' && (await entryKind(path.join(homeDir, '.claude.json'))) !== 'missing') {
      findings.push('~/.claude.json: Claude Code keeps its own MCP servers here, mixed with sign-in data, so it is not read');
    }
  }
  return { items, findings };
}

// ---- Importing --------------------------------------------------------------------------------------------------

async function copyToBackup(source: string, destination: string): Promise<void> {
  await fs.mkdir(path.dirname(destination), { recursive: true });
  await fs.copyFile(source, destination);
}

/** Copies a skill folder or file to the backup folder, then removes the original, so the replacement is clean. */
async function moveToBackup(source: string, destination: string): Promise<void> {
  await fs.mkdir(path.dirname(destination), { recursive: true });
  if ((await entryKind(source)) === 'dir') await fs.cp(source, destination, { recursive: true });
  else await fs.copyFile(source, destination);
  await fs.rm(source, { recursive: true, force: true });
}

/** The folder that will hold the item must not be a symlink, or a write would leave the Codoptic folder. */
async function parentIsSafe(dir: string): Promise<boolean> {
  const parent = path.dirname(dir);
  const kind = await entryKind(parent);
  return kind === 'missing' || kind === 'dir';
}

async function importOne(item: ScannedItem, replace: boolean, root: string, homeDir: string, backupDir: string): Promise<ImportOutcome> {
  const c = item.candidate;
  const base = { id: c.id, name: c.name, kind: c.kind, notes: [...c.notes] };
  if (c.problem) return { ...base, status: 'skipped', reason: c.problem };
  const targets = importTargets(c.scope, root, homeDir);
  const replaceNote = 'Nothing was changed; tick Replace to swap it, keeping the old one as a backup.';

  if (c.kind === 'mcp') {
    const current = await readMcpObject(targets.mcp);
    if (!current.ok) return { ...base, status: 'skipped', reason: current.reason };
    const servers = current.servers ?? {};
    const exists = Object.prototype.hasOwnProperty.call(servers, c.name);
    if (exists && !replace) return { ...base, status: 'skipped', reason: `Codoptic already has an MCP server named "${c.name}". ${replaceNote}` };
    const next = { ...current.doc, mcpServers: { ...servers, [c.name]: item.mcpEntry } };
    const text = `${JSON.stringify(next, null, 2)}\n`;
    // Writes only a file Codoptic will read, so a bad entry cannot stop the other servers from loading.
    const check = parseMcpConfig(text, c.scope);
    if (!check.ok) return { ...base, status: 'skipped', reason: `Codoptic would not read mcp.json after this change: ${check.reason}` };
    let backup: string | undefined;
    if (exists) {
      backup = path.join(backupDir, 'mcp');
      await copyToBackup(targets.mcp, path.join(backup, 'mcp.json'));
    }
    await writeFileAtomic(targets.mcp, text);
    const setNames = c.mcp?.setNames ?? [];
    const notes = [
      'Off until you approve it on its card. Its tools are not offered before then.',
      ...(setNames.length ? [`Set ${setNames.join(', ')} in mcp.json, then approve the server.`] : []),
      ...c.notes,
    ];
    return { ...base, notes, status: exists ? 'replaced' : 'imported', ...(backup ? { backup } : {}) };
  }

  const isSkill = c.kind === 'skill';
  const destination = isSkill ? path.join(targets.skills, c.name) : path.join(c.kind === 'agent' ? targets.agents : targets.commands, `${c.name}.md`);
  const existing = await entryKind(destination);
  if (existing !== 'missing' && !replace) return { ...base, status: 'skipped', reason: `Codoptic already has a ${c.kind} named "${c.name}". ${replaceNote}` };
  if (existing === 'other') return { ...base, status: 'skipped', reason: 'the Codoptic copy is a symlink or not a regular file, so it was not touched' };
  if (!(await parentIsSafe(destination))) return { ...base, status: 'skipped', reason: 'a Codoptic folder is a symlink or not a folder; refused' };

  const scrubbed = scrubSecrets(item.content ?? '');
  const extras = (item.extraFiles ?? []).map((file) => ({ name: file.name, ...scrubSecrets(file.content) }));
  const removed = scrubbed.removed + extras.reduce((sum, file) => sum + file.removed, 0);
  const notes = [...c.notes];
  if (removed > 0) notes.push(`${removed} secret-looking value${removed === 1 ? ' was' : 's were'} removed from the copy. Check the file before you use it.`);
  let backup: string | undefined;
  if (existing !== 'missing') {
    backup = path.join(backupDir, isSkill ? 'skills' : c.kind === 'agent' ? 'agents' : 'commands', isSkill ? c.name : `${c.name}.md`);
    await moveToBackup(destination, backup);
  }
  if (isSkill) {
    await writeFileAtomic(path.join(destination, 'SKILL.md'), scrubbed.text);
    // 0o644: plain files, never executable, whatever the source file's mode was.
    for (const file of extras) await writeFileAtomic(path.join(destination, file.name), file.text, 0o644);
  } else {
    await writeFileAtomic(destination, scrubbed.text);
  }
  return { ...base, notes, status: existing === 'missing' ? 'imported' : 'replaced', ...(backup ? { backup } : {}) };
}

/**
 * Imports only the selected items. Each id is looked up in a fresh scan, so a stale or invented id imports nothing.
 * Backups go to the project's state folder, outside the repository.
 */
export async function importAgentSetup(options: ScanOptions & { selections: ImportSelection[]; now?: () => number }): Promise<ImportResult> {
  const homeDir = options.homeDir ?? os.homedir();
  const scan = await scanAgentSetup(options);
  const byId = new Map(scan.items.map((item) => [item.candidate.id, item]));
  const stamp = new Date((options.now ?? Date.now)()).toISOString().replace(/[:.]/g, '-');
  const backupDir = projectStatePath(options.root, 'import-backups', stamp);
  const outcomes: ImportOutcome[] = [];
  const seen = new Set<string>();
  for (const selection of options.selections) {
    if (seen.has(selection.id)) continue;
    seen.add(selection.id);
    const item = byId.get(selection.id);
    if (!item) {
      outcomes.push({ id: selection.id, name: '', status: 'skipped', reason: 'It is no longer found. Scan again and choose it again.', notes: [] });
      continue;
    }
    try {
      outcomes.push(await importOne(item, selection.replace === true, options.root, homeDir, backupDir));
    } catch {
      outcomes.push({ id: item.candidate.id, name: item.candidate.name, kind: item.candidate.kind, status: 'skipped', reason: 'it could not be written. Nothing was changed for it.', notes: [] });
    }
  }
  return { outcomes, findings: scan.findings };
}

/** The public view of a scan: no content and no MCP values. */
export function publicCandidates(items: ScannedItem[]): ImportCandidate[] {
  return items.map((item) => item.candidate);
}
