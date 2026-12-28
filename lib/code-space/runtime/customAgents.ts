import os from 'node:os';
import path from 'node:path';
import { convertClaudeAgentFile } from './claudeAgentFile';
import { COMMAND_NAME_PATTERN, scanMarkdownDir, withClaudeFiles, type ProjectCommandFile } from './customCommands';
import { approvedPluginTexts } from './mcp/plugins';
import type { SubagentSpawnRequest } from './subagentRunner';
import { promises as fs } from 'node:fs';

/**
 * Custom agents: `.codoptic/agents/<name>.md` defines a named helper the model starts with spawn_subagent {agent}.
 * The file's frontmatter gives its description, its tools and an isolation choice; its body is the agent's brief.
 *
 * Like commands, a repository's agents come from untrusted files, so they apply only in a trusted workspace and are
 * part of its trust unit. An agent can only narrow what a helper may do. A helper with no write tool in its list is
 * read-only, and one that has a write tool always runs in its own worktree, so what it writes comes back on a branch
 * and never lands in the parent's tree unreviewed.
 */

export const PROJECT_AGENT_DIR = '.codoptic/agents';
export const CLAUDE_AGENT_DIR = '.claude/agents';
const MAX_BRIEF_CHARS = 16_000;
const MAX_TOOLS = 64;
const TOOL_NAME = /^[a-z][a-z0-9_]{0,63}$/;
const DESCRIPTION_CHARS = 160;
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/;

export function userAgentsRoot(): string {
  return process.env.CODOPTIC_AGENTS_DIR?.trim() || path.join(os.homedir(), '.codoptic', 'agents');
}

/** True when this file is one Codoptic itself writes: `.codoptic/agents` or `~/.codoptic/agents`. Claude and plugin files are not. */
export function agentEditable(filePath: string): boolean {
  return filePath.startsWith(`${PROJECT_AGENT_DIR}/`) || filePath.startsWith('~/.codoptic/agents/');
}

export interface CustomAgent {
  name: string;
  origin: 'project' | 'user';
  description: string;
  tools?: string[];
  disallowedTools?: string[];
  isolation?: 'worktree';
  /** The model this helper runs on, on the run's own provider and key. */
  model?: string;
  brief: string;
  path: string;
}

export type ParsedAgent =
  | { ok: true; description: string; tools?: string[]; disallowedTools?: string[]; isolation?: 'worktree'; model?: string; brief: string }
  | { ok: false; reason: string };

function unquote(value: string): string {
  const quote = value[0];
  return (quote === '"' || quote === "'") && value.length >= 2 && value.endsWith(quote) ? value.slice(1, -1) : value;
}

function toolList(raw: string): string[] | null {
  const names = raw.replace(/^\[|\]$/g, '').split(',').map((part) => unquote(part.trim())).filter(Boolean);
  if (names.length > MAX_TOOLS || names.some((name) => !TOOL_NAME.test(name))) return null;
  return names;
}

export function parseAgentFile(text: string): ParsedAgent {
  const normalised = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (!normalised.startsWith('---\n')) return { ok: false, reason: 'missing frontmatter: the file must start with a --- line and give a description' };
  const lines = normalised.split('\n');
  const close = lines.indexOf('---', 1);
  if (close < 0) return { ok: false, reason: 'frontmatter is not closed by a --- line' };
  let description = '';
  let tools: string[] | undefined;
  let disallowedTools: string[] | undefined;
  let isolation: 'worktree' | undefined;
  let model: string | undefined;
  const front = lines.slice(1, close);
  for (const [at, line] of front.entries()) {
    const match = /^([a-z][a-z-]*):\s*(.*)$/.exec(line);
    if (!match) continue;
    const key = match[1];
    let value = (match[2] ?? '').trim();
    if (key === 'description' && /^[>|][+-]?$/.test(value)) {
      const end = front.findIndex((next, index) => index > at && /^\S/.test(next));
      value = front.slice(at + 1, end < 0 ? undefined : end).join(' ');
    }
    if (key === 'description') {
      // eslint-disable-next-line no-control-regex
      description = unquote(value).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, DESCRIPTION_CHARS);
    } else if (key === 'tools' || key === 'disallowed-tools') {
      const list = toolList(value);
      if (!list) return { ok: false, reason: `${key} must be a comma-separated list of tool names (at most ${MAX_TOOLS})` };
      if (key === 'tools') tools = list;
      else disallowedTools = list;
    } else if (key === 'isolation') {
      if (unquote(value) !== 'worktree') return { ok: false, reason: 'isolation must be "worktree" when it is given' };
      isolation = 'worktree';
    } else if (key === 'model') {
      model = unquote(value);
      if (!MODEL_ID.test(model)) return { ok: false, reason: 'model must be a model id, such as provider/name:tag' };
    }
  }
  if (!description) return { ok: false, reason: 'frontmatter has no description' };
  const brief = lines.slice(close + 1).join('\n').trim();
  if (!brief) return { ok: false, reason: 'the agent has no instructions (the file body is empty)' };
  if (brief.length > MAX_BRIEF_CHARS) return { ok: false, reason: `the instructions are longer than ${MAX_BRIEF_CHARS} characters` };
  return { ok: true, description, ...(tools ? { tools } : {}), ...(disallowedTools ? { disallowedTools } : {}), ...(isolation ? { isolation } : {}), ...(model ? { model } : {}), brief };
}

export async function scanProjectAgents(projectRoot: string): Promise<{ files: ProjectCommandFile[]; findings: string[] }> {
  const findings: string[] = [];
  const parent = await fs.lstat(path.join(projectRoot, '.codoptic')).catch(() => null);
  if (parent && !parent.isDirectory()) return { files: [], findings: ['.codoptic: not a real folder (a symlink is refused)'] };
  const files = await scanMarkdownDir(path.join(projectRoot, PROJECT_AGENT_DIR), PROJECT_AGENT_DIR, findings, 'agent', parseAgentFile);
  // A Claude agent names its tools in Claude's words. The file itself, not our reading of it, is what the person trusts.
  return { files: await withClaudeFiles(projectRoot, CLAUDE_AGENT_DIR, files, findings, 'agent', (text) => parseAgentFile(convertClaudeAgentFile(text).text)), findings };
}

function toAgent(file: ProjectCommandFile, origin: 'project' | 'user'): CustomAgent | null {
  const parsed = parseAgentFile(file.path.startsWith(CLAUDE_AGENT_DIR) ? convertClaudeAgentFile(file.content).text : file.content);
  if (!parsed.ok) return null;
  return {
    name: file.name,
    origin,
    description: parsed.description,
    ...(parsed.tools ? { tools: parsed.tools } : {}),
    ...(parsed.disallowedTools ? { disallowedTools: parsed.disallowedTools } : {}),
    ...(parsed.isolation ? { isolation: parsed.isolation } : {}),
    ...(parsed.model ? { model: parsed.model } : {}),
    brief: parsed.brief,
    path: file.path,
  };
}

export interface AgentOptions {
  projectRoot: string;
  projectTrusted: boolean;
  userRoot: string;
}

/** The agents the model may start. An untrusted workspace contributes none; a project agent shadows a user one. */
export async function resolveAgents(options: AgentOptions): Promise<{ agents: CustomAgent[]; findings: string[] }> {
  const findings: string[] = [];
  const project = options.projectTrusted ? await scanProjectAgents(options.projectRoot) : { files: [], findings: [] };
  findings.push(...project.findings);
  const user = await scanMarkdownDir(options.userRoot, '~/.codoptic/agents', findings, 'agent', parseAgentFile);
  const agents = project.files.map((file) => toAgent(file, 'project')).filter((agent): agent is CustomAgent => agent !== null);
  const taken = new Set(agents.map((agent) => agent.name));
  for (const file of user) {
    if (taken.has(file.name)) {
      findings.push(`${file.name}: user agent is shadowed by the project agent of the same name`);
      continue;
    }
    const agent = toAgent(file, 'user');
    if (agent) agents.push(agent);
    taken.add(file.name);
  }
  // Plugin agents are written for Claude Code, so their tool names are changed to Codoptic's, as an import does.
  for (const file of await approvedPluginTexts(options.projectRoot, options.userRoot, 'agents')) {
    const content = convertClaudeAgentFile(file.text).text;
    const parsed = parseAgentFile(content);
    if (!parsed.ok) findings.push(`${file.path}: ${parsed.reason}`);
    else if (taken.has(file.name)) findings.push(`${file.name}: plugin agent is not used, as the name is taken`);
    else {
      const agent = toAgent({ name: file.name, path: file.path, content, description: parsed.description }, file.source);
      if (agent) agents.push(agent);
      taken.add(file.name);
    }
  }
  return { agents, findings };
}

/** Tools that change files or run commands. An agent that lists one of these is a writer. */
const WRITE_TOOLS = new Set(['edit_file', 'create_files', 'create_directory', 'apply_patch', 'propose_patch', 'propose_edit_blocks', 'run_command', 'git_commit']);

/** The spawn request for an agent: read-only unless its tool list has a write tool, and then always in a worktree. */
export function agentSpawnRequest(agent: CustomAgent, task: string): SubagentSpawnRequest {
  const writes = agent.tools?.some((tool) => WRITE_TOOLS.has(tool)) ?? false;
  return {
    role: writes ? 'implementer' : 'explorer',
    task,
    readOnly: !writes,
    ...(agent.tools ? { allowedTools: agent.tools } : {}),
    ...(agent.disallowedTools ? { disallowedTools: agent.disallowedTools } : {}),
    ...(writes ? { isolation: 'worktree' as const } : {}),
    ...(agent.model ? { model: agent.model } : {}),
    brief: agent.brief,
    agentName: agent.name,
  };
}

/** One line per agent for the system prompt. */
export function agentIndexLines(agents: CustomAgent[]): string[] {
  return agents.map((agent) => `- ${agent.name}: ${agent.description}`);
}

/** The markdown file for a named helper. */
export function agentFileText(description: string, brief: string, tools?: string[]): string {
  // eslint-disable-next-line no-control-regex
  const line = description.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, DESCRIPTION_CHARS);
  const toolLine = tools?.length ? `tools: ${tools.join(', ')}\n` : '';
  return `---\ndescription: ${line}\n${toolLine}---\n${brief.trim()}\n`;
}

/** Writes a helper the person named. Project helpers go in `.codoptic/agents`; others in the user folder. */
export async function saveCustomAgent(options: {
  name: string;
  description: string;
  brief: string;
  tools?: string[];
  origin: 'project' | 'user';
  projectRoot?: string;
  userRoot?: string;
}): Promise<{ ok: true; path: string } | { ok: false; reason: string }> {
  const name = options.name.trim().toLowerCase();
  if (!COMMAND_NAME_PATTERN.test(name)) return { ok: false, reason: 'Name a helper with lowercase letters, digits and hyphens, starting with a letter.' };
  const text = agentFileText(options.description, options.brief, options.tools);
  const parsed = parseAgentFile(text);
  if (!parsed.ok) return { ok: false, reason: parsed.reason };
  const dir = options.origin === 'project'
    ? options.projectRoot ? path.join(options.projectRoot, PROJECT_AGENT_DIR) : ''
    : options.userRoot ?? userAgentsRoot();
  if (!dir) return { ok: false, reason: 'Open a project first.' };
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, `${name}.md`);
  await fs.writeFile(file, text, 'utf8');
  return { ok: true, path: file };
}
