import { promises as fs } from 'node:fs';
import path from 'node:path';
import { safeReadTextFile } from './repoMap';

export interface LoadedInstruction {
  path: string;
  precedence: number;
  summary: string;
  content: string;
}

const INSTRUCTION_FILES = ['AGENTS.md', 'CLAUDE.md', 'INSTRUCTIONS.md', 'PROJECT_RULES.md', '.cursor/rules', 'AGENTS.override.md'];

export class InstructionLoader {
  async loadProjectInstructions(root: string, explicitPlanPath?: string | null): Promise<LoadedInstruction[]> {
    const loaded: LoadedInstruction[] = [];
    if (explicitPlanPath) {
      const content = await safeReadTextFile(root, explicitPlanPath);
      if (content) loaded.push(toInstruction(explicitPlanPath, 2, content));
    }
    for (const [index, file] of INSTRUCTION_FILES.entries()) {
      const content = await safeReadTextFile(root, file);
      if (content) loaded.push(toInstruction(file, 3 + index, content));
    }
    // `.cursor/rules` is a directory of *.mdc / *.md rule files, not a file; the single-file read above misses it.
    for (const file of await listCursorRules(root)) {
      const content = await safeReadTextFile(root, file);
      if (content) loaded.push(toInstruction(file, 20, content));
    }
    return loaded;
  }
}

const NESTED_INSTRUCTION_FILES = ['AGENTS.md', 'CLAUDE.md'];
const MAX_CURSOR_RULE_FILES = 12;

async function listCursorRules(root: string): Promise<string[]> {
  const entries = await fs.readdir(path.join(root, '.cursor', 'rules'), { withFileTypes: true }).catch(() => []);
  return entries
    .filter((entry) => entry.isFile() && /\.(md|mdc)$/i.test(entry.name))
    .map((entry) => `.cursor/rules/${entry.name}`)
    .sort()
    .slice(0, MAX_CURSOR_RULE_FILES);
}

/**
 * Directory-scoped rules, the way Claude Code and Cursor apply them: when the agent first touches a
 * file under `packages/api/`, that folder's AGENTS.md / CLAUDE.md (and those of any folder between it
 * and the repo root) apply to it. `seen` records what was already shown so each file is surfaced once.
 */
export async function loadNestedInstructions(root: string, relativePath: string, seen: Set<string>): Promise<LoadedInstruction[]> {
  const parts = relativePath.replace(/\\/g, '/').split('/').filter(Boolean);
  parts.pop(); // the file itself
  const found: LoadedInstruction[] = [];
  for (let depth = 1; depth <= parts.length; depth += 1) {
    const dir = parts.slice(0, depth).join('/');
    for (const name of NESTED_INSTRUCTION_FILES) {
      const file = `${dir}/${name}`;
      if (seen.has(file)) continue;
      seen.add(file);
      const content = await safeReadTextFile(root, file);
      if (content) found.push(toInstruction(file, 30 + depth, content));
    }
  }
  return found;
}

function toInstruction(filePath: string, precedence: number, content: string): LoadedInstruction {
  const redacted = redactSecrets(content.slice(0, 20_000));
  const summary = redacted.split(/\r?\n/).find((line) => line.trim())?.slice(0, 220) ?? 'Project instruction file';
  return {
    path: filePath,
    precedence,
    content: redacted,
    summary,
  };
}

export function instructionCatalog(instructions: LoadedInstruction[]): string {
  return instructions.map((item) => `- ${item.path}: ${item.summary}`).join('\n');
}

function redactSecrets(content: string): string {
  return content
    .replace(/(api[_-]?key|token|secret|password|authorization|cookie)=\S+/gi, '$1=[REDACTED]')
    .replace(/\b(sk-[a-z0-9_-]{12,}|ghp_[a-z0-9_]{20,}|xox[baprs]-[a-z0-9-]{20,})\b/gi, '[REDACTED]');
}
