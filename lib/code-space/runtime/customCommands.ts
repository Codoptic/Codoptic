import { approvedPluginTexts } from './mcp/plugins';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CALL_NAME, CALL_NAME_PATTERN } from './skillFormat';
import { readSkillFileBounded } from './skillLoader';
import { skillByName } from './skills';

/**
 * Custom slash commands: `.codoptic/commands/<name>.md` is a prompt template the user runs as `/<name> arguments`.
 *
 * A project's commands come from a repository, so they are trusted exactly like its instruction files: they apply only
 * in a trusted workspace, and they are part of the trust unit, so changing one asks again. The user's own commands live
 * in `~/.codoptic/commands` and need no trust. A command is only a prompt. It grants no tool, so an `allowed-tools` line
 * in its frontmatter is ignored. Files are opened without following a symlink and are size and binary checked.
 */

export const PROJECT_COMMAND_DIR = '.codoptic/commands';
export const CLAUDE_COMMAND_DIR = '.claude/commands';
export const COMMAND_NAME_PATTERN = /^[a-z][a-z0-9-]{0,63}$/;
export const MAX_COMMANDS_PER_ORIGIN = 64;
/** The longest prompt a command may expand to. */
export const MAX_EXPANDED_CHARS = 32_000;
const DESCRIPTION_CHARS = 160;

export function userCommandsRoot(): string {
  return path.join(os.homedir(), '.codoptic', 'commands');
}

export interface CustomCommand {
  name: string;
  origin: 'project' | 'user';
  description: string;
  argumentHint?: string;
  body: string;
  path: string;
}

export interface ProjectCommandFile {
  name: string;
  path: string;
  content: string;
  description: string;
}

export type ParsedCommand = { ok: true; description: string; argumentHint?: string; body: string } | { ok: false; reason: string };

function unquote(value: string): string {
  const quote = value[0];
  return (quote === '"' || quote === "'") && value.length >= 2 && value.endsWith(quote) ? value.slice(1, -1) : value;
}

function oneLine(text: string, max = DESCRIPTION_CHARS): string {
  // eslint-disable-next-line no-control-regex
  const flat = text.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').replace(/^[#\s]+/, '').trim();
  return flat.length > max ? `${flat.slice(0, max - 3)}...` : flat;
}

export function parseCommandFile(text: string): ParsedCommand {
  const normalised = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  let body = normalised;
  let description = '';
  let argumentHint: string | undefined;
  if (normalised.startsWith('---\n')) {
    const lines = normalised.split('\n');
    const close = lines.indexOf('---', 1);
    if (close < 0) return { ok: false, reason: 'frontmatter is not closed by a --- line' };
    for (const line of lines.slice(1, close)) {
      const match = /^([a-z][a-z-]*):\s*(.*)$/.exec(line);
      if (!match) continue;
      const value = unquote((match[2] ?? '').trim());
      if (match[1] === 'description') description = oneLine(value);
      else if (match[1] === 'argument-hint') argumentHint = oneLine(value, 80) || undefined;
    }
    body = lines.slice(close + 1).join('\n');
  }
  if (!body.trim()) return { ok: false, reason: 'the command has no prompt text' };
  if (!description) description = oneLine(body.split('\n').find((line) => line.trim()) ?? '');
  return { ok: true, description, ...(argumentHint ? { argumentHint } : {}), body };
}

/** Words split on spaces, with "double" or 'single' quotes keeping a group together. An unclosed quote runs to the end. */
export function splitArguments(args: string): string[] {
  const words: string[] = [];
  let current = '';
  let quote: string | null = null;
  let started = false;
  for (const char of args) {
    if (quote) {
      if (char === quote) quote = null;
      else current += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      started = true;
    } else if (/\s/.test(char)) {
      if (started || current) words.push(current);
      current = '';
      started = false;
    } else {
      current += char;
    }
  }
  if (started || current) words.push(current);
  return words;
}

/**
 * Fill `$ARGUMENTS`, `$ARGUMENTS[0]` (the first word) and `$1` to `$9` (the first is `$1`; in a file that uses `$0`, the first is `$0`,
 * as Claude Code now counts). A template that uses neither gets the arguments appended, so they are not lost.
 */
export function renderCommand(body: string, args: string): string {
  const trimmed = args.trim();
  const words = splitArguments(trimmed);
  const uses = /\$(?:ARGUMENTS|\d(?!\d))/.test(body);
  const first = /\$0(?!\d)/.test(body) ? 0 : 1;
  const filled = body.replace(/\$(?:ARGUMENTS(?:\[(\d{1,2})\])?|(\d)(?!\d))/g, (_all, at?: string, place?: string) => (at !== undefined ? words[Number(at)] ?? '' : place !== undefined ? words[Number(place) - first] ?? '' : trimmed));
  return !uses && trimmed ? `${filled}\n\nARGUMENTS: ${trimmed}` : filled;
}

/**
 * The markdown files in one folder, each checked the same way: a valid lowercase name, a regular file (never a
 * symlink), within the size and binary limits, and accepted by `parse`. Bad files are reported, not thrown.
 */
export async function scanMarkdownDir(
  dir: string,
  label: string,
  findings: string[],
  noun: string,
  parse: (text: string) => { ok: true; description: string } | { ok: false; reason: string },
): Promise<ProjectCommandFile[]> {
  let entries;
  try {
    const stat = await fs.lstat(dir);
    if (!stat.isDirectory()) {
      findings.push(`${label}: not a real folder (a symlink is refused)`);
      return [];
    }
    entries = (await fs.readdir(dir, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1));
  } catch {
    return [];
  }
  const out: ProjectCommandFile[] = [];
  for (const entry of entries) {
    if (!entry.name.toLowerCase().endsWith('.md')) continue;
    const name = entry.name.slice(0, -3);
    const where = `${label}/${entry.name}`;
    if (!COMMAND_NAME_PATTERN.test(name)) {
      findings.push(`${where}: "${name.slice(0, 40)}" is not a valid ${noun} name (lowercase letters, digits and hyphens, starting with a letter)`);
      continue;
    }
    if (entry.isSymbolicLink() || !entry.isFile()) {
      findings.push(`${where}: not a regular file (a symlink is refused)`);
      continue;
    }
    if (out.length >= MAX_COMMANDS_PER_ORIGIN) {
      findings.push(`${label}: more than ${MAX_COMMANDS_PER_ORIGIN} ${noun}s; the rest are ignored`);
      break;
    }
    const read = await readSkillFileBounded(path.join(dir, entry.name));
    if (!read.ok) {
      findings.push(`${where}: ${read.reason}`);
      continue;
    }
    const parsed = parse(read.text);
    if (!parsed.ok) {
      findings.push(`${where}: ${parsed.reason}`);
      continue;
    }
    out.push({ name, path: where, content: read.text, description: parsed.description });
  }
  return out;
}

/** A project's files for Claude Code, after its own for Codoptic: one of the same name there is not used. */
export async function withClaudeFiles(projectRoot: string, dir: string, own: ProjectCommandFile[], findings: string[], noun: string, parse: Parameters<typeof scanMarkdownDir>[4]): Promise<ProjectCommandFile[]> {
  if (!(await fs.lstat(path.join(projectRoot, '.claude')).catch(() => null))?.isDirectory()) return own;
  const theirs = await scanMarkdownDir(path.join(projectRoot, dir), dir, findings, noun, parse);
  return [...own, ...theirs.filter((file) => !own.some((known) => known.name === file.name))];
}

/** The repository's command files: both the trust hash and, once trusted, the commands are built from this. */
export async function scanProjectCommands(projectRoot: string): Promise<{ files: ProjectCommandFile[]; findings: string[] }> {
  const findings: string[] = [];
  const parent = await fs.lstat(path.join(projectRoot, '.codoptic')).catch(() => null);
  if (parent && !parent.isDirectory()) return { files: [], findings: ['.codoptic: not a real folder (a symlink is refused)'] };
  const files = await scanMarkdownDir(path.join(projectRoot, PROJECT_COMMAND_DIR), PROJECT_COMMAND_DIR, findings, 'command', parseCommandFile);
  return { files: await withClaudeFiles(projectRoot, CLAUDE_COMMAND_DIR, files, findings, 'command', parseCommandFile), findings };
}

function toCommand(file: ProjectCommandFile, origin: 'project' | 'user'): CustomCommand {
  const parsed = parseCommandFile(file.content);
  const body = parsed.ok ? parsed.body : '';
  return { name: file.name, origin, description: file.description, ...(parsed.ok && parsed.argumentHint ? { argumentHint: parsed.argumentHint } : {}), body, path: file.path };
}

/** A skill the person may call as `/name`. The caller passes the run's catalogue, already limited to a trusted workspace. */
export interface CallableSkill {
  id: string;
  description: string;
  origin: 'builtin' | 'project' | 'user';
  argumentHint?: string;
  modelOnly?: boolean;
}

export interface CommandOptions {
  projectRoot: string;
  projectTrusted: boolean;
  userRoot: string;
  skills?: CallableSkill[];
}

/** The commands the user may run. An untrusted workspace contributes none; a project command shadows a user one. */
export async function resolveCommands(options: CommandOptions): Promise<{ commands: CustomCommand[]; findings: string[] }> {
  const findings: string[] = [];
  const project = options.projectTrusted ? await scanProjectCommands(options.projectRoot) : { files: [], findings: [] };
  findings.push(...project.findings);
  const user = await scanMarkdownDir(options.userRoot, '~/.codoptic/commands', findings, 'command', parseCommandFile);
  const commands = project.files.map((file) => toCommand(file, 'project'));
  const taken = new Set(commands.map((command) => command.name));
  for (const file of user) {
    if (taken.has(file.name)) {
      findings.push(`${file.name}: user command is shadowed by the project command of the same name`);
      continue;
    }
    commands.push(toCommand(file, 'user'));
    taken.add(file.name);
  }
  for (const file of await approvedPluginTexts(options.projectRoot, options.userRoot, 'commands')) {
    const parsed = parseCommandFile(file.text);
    if (!parsed.ok) findings.push(`${file.path}: ${parsed.reason}`);
    else if (taken.has(file.name)) findings.push(`${file.name}: plugin command is not used, as the name is taken`);
    else {
      taken.add(file.name);
      commands.push(toCommand({ name: file.name, path: file.path, content: file.text, description: parsed.description }, file.source));
    }
  }
  return { commands, findings };
}

export interface CommandListing {
  name: string;
  description: string;
  argumentHint?: string;
  origin: 'project' | 'user' | 'skill' | 'mcp' | 'workflow';
}

/** The skills that can be called by name: a command of the same name wins, and a name a command cannot have is left out. */
function callableSkills(options: CommandOptions, commandNames: Set<string>): CallableSkill[] {
  const seen = new Set<string>();
  return (options.skills ?? []).filter((skill) => {
    if (skill.modelOnly || !CALL_NAME_PATTERN.test(skill.id) || commandNames.has(skill.id) || seen.has(skill.id)) return false;
    seen.add(skill.id);
    return true;
  });
}

/** What a command picker shows: names and hints, never the prompt text. */
export async function listCommandsForRun(options: CommandOptions): Promise<CommandListing[]> {
  const { commands } = await resolveCommands(options);
  const listed: CommandListing[] = commands
    .map((command) => ({ name: command.name, description: command.description, ...(command.argumentHint ? { argumentHint: command.argumentHint } : {}), origin: command.origin }))
    .sort((a, b) => (a.name < b.name ? -1 : 1));
  const skills: CommandListing[] = callableSkills(options, new Set(commands.map((command) => command.name)))
    .map((skill) => ({ name: skill.id, description: skill.description, argumentHint: skill.argumentHint ?? '<task>', origin: 'skill' as const }))
    .sort((a, b) => (a.name < b.name ? -1 : 1));
  return [...listed, ...skills];
}

/** Command names standing at the start of a message, one after another: `/qa-tester /deep-research compare these`. */
const STACKED = new RegExp(`^/(${CALL_NAME})(?=\\s|$)\\s*`);
/** A name further on in the text, as a word of its own. A path such as /etc/hosts is not one. */
const NAMED_LATER = new RegExp(`(?<=\\s)/(${CALL_NAME})(?=\\s|$|[.,;:!?)](?:\\s|$))`, 'g');
export const MAX_COMMANDS_PER_MESSAGE = 6;

export interface ExpandedMessage {
  /** Every command and skill used, in order. */
  command: string;
  origin: 'project' | 'user' | 'skill' | 'mcp';
  expanded: string;
}

/** A skill written the way it used to be called here (`/liam-skills-qa-tester`) or in Claude (`/bmad-help`) is put under its name now. */
function withKnownNames(text: string, commands: CustomCommand[], skills: CallableSkill[]): string {
  return text.replace(new RegExp(`(^|\\s)/(${CALL_NAME})(?=\\s|$|[.,;!?])`, 'g'), (all, before: string, name: string) => {
    if (commands.some((command) => command.name === name)) return all;
    const skill = skillByName(name, skills);
    return skill ? `${before}/${skill.id}` : all;
  });
}

/**
 * Every command and skill a message names. Those stacked at the start are used, as when each is typed alone. One named
 * later, inside a sentence, is only offered: the words around it say whether it is wanted ("explain what /deploy does").
 */
export async function expandSlashCommands(text: string, options: CommandOptions): Promise<ExpandedMessage | null> {
  const { commands } = await resolveCommands(options);
  const skills = callableSkills(options, new Set(commands.map((command) => command.name)));
  const known = (name: string) => commands.some((command) => command.name === name) || skills.some((skill) => skill.id === name);
  let rest = withKnownNames(text.trim(), commands, skills);
  const stacked: string[] = [];
  for (let match = STACKED.exec(rest); match && known(match[1]!) && stacked.length < MAX_COMMANDS_PER_MESSAGE; match = STACKED.exec(rest)) {
    if (!stacked.includes(match[1]!)) stacked.push(match[1]!);
    rest = rest.slice(match[0].length);
  }
  const later = [...new Set([...` ${rest}`.matchAll(NAMED_LATER)].map((match) => match[1]!))]
    .filter((name) => known(name) && !stacked.includes(name))
    .slice(0, MAX_COMMANDS_PER_MESSAGE - stacked.length);
  if (!stacked.length && !later.length) return null;

  if (stacked.length === 1 && !later.length) return expandSlashCommand(`/${stacked[0]} ${rest}`, options);
  const body = (name: string) => commands.find((command) => command.name === name)?.body;
  const usedSkills = stacked.filter((name) => body(name) === undefined);
  const parts: string[] = [];
  if (usedSkills.length) {
    parts.push(
      `Use ${usedSkills.length === 1 ? 'this skill' : 'all of these skills'} for this request: ${usedSkills.map((name) => `"${name}"`).join(', ')}. Call read_skill for each one first, then follow ${usedSkills.length === 1 ? 'it' : 'them together'}. Where two disagree, the one named first wins.`,
    );
  }
  for (const name of stacked) {
    const template = body(name);
    if (template !== undefined) parts.push(renderCommand(template, rest));
  }
  for (const name of later) {
    const template = body(name);
    parts.push(
      template === undefined
        ? `The message names the skill "${name}". If its wording asks for it to be used, call read_skill with id "${name}" and follow it.`
        : `The message names the saved prompt /${name}. If its wording asks for it to be used, this is that prompt:\n${renderCommand(template, '')}`,
    );
  }
  // A saved prompt already holds the words typed after it.
  if (rest && (usedSkills.length || !stacked.length)) parts.unshift(`Task: ${rest}`);
  const used = [...stacked, ...later];
  const first = used[0]!;
  return {
    command: used.join(', '),
    origin: commands.find((command) => command.name === first)?.origin ?? 'skill',
    expanded: parts.join('\n\n').slice(0, MAX_EXPANDED_CHARS),
  };
}

/** `/name args` becomes the command's filled template. Anything that is not exactly a known command stays as typed. */
export async function expandSlashCommand(
  text: string,
  options: CommandOptions,
): Promise<{ command: string; origin: 'project' | 'user' | 'skill'; expanded: string } | null> {
  const { commands } = await resolveCommands(options);
  const skills = callableSkills(options, new Set(commands.map((command) => command.name)));
  const match = new RegExp(`^/(${CALL_NAME})(?=\\s|$)([\\s\\S]*)$`).exec(withKnownNames(text.trim(), commands, skills));
  if (!match) return null;
  const name = match[1] ?? '';
  const found = commands.find((command) => command.name === name);
  if (!found) {
    // `/skill-name task`: the person names a skill; the model is told to read it and follow it for the task they typed.
    const skill = skills.find((item) => item.id === name);
    if (!skill) return null;
    const task = (match[2] ?? '').trim();
    const expanded = `Use the "${skill.id}" skill for this request. Call read_skill with id "${skill.id}" first, then follow what it says.${task ? `\n\nTask: ${task}` : ''}`;
    return { command: name, origin: 'skill', expanded: expanded.slice(0, MAX_EXPANDED_CHARS) };
  }
  const expanded = renderCommand(found.body, match[2] ?? '').slice(0, MAX_EXPANDED_CHARS);
  return { command: name, origin: found.origin, expanded };
}
