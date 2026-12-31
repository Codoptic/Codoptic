import { promises as fs } from 'node:fs';
import path from 'node:path';
import { listRepositoryFiles } from './repoMap';

/**
 * Short notes a run reads beside a project memory. Two kinds, both only where code can tell with confidence:
 * a file the memory names that is not in the project, and one setting that two memories give two different values.
 * Nothing is marked on a guess. The memory text itself is never changed.
 */

/** The most paths checked for each memory: a cheap stat each, never a read. */
const MAX_PATHS_PER_MEMORY = 5;
const CODE_EXTENSIONS = new Set(['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'mts', 'cts', 'json', 'md', 'py', 'css', 'scss', 'html', 'yml', 'yaml', 'toml', 'sh', 'go', 'rs', 'sql', 'swift', 'kt', 'java', 'rb', 'xml', 'plist']);
/** A line that talks about a file to be made, an example or a sample is not a claim that the file exists. */
const NOT_A_CLAIM = /\b(create|creat(e|es|ing|ed)|new file|will add|to be (added|made|created)|example|e\.g\.|for instance|such as|template|sample|placeholder|would be|could be|planned|plan to|proposed)\b/i;
/** Keys whose values change on purpose (dates, counts, status), so two values are not a conflict. */
const CHANGING_KEYS = /^(date|dated|updated|last|time|when|since|created|modified|status|count|total|todo|note|notes|owner|name|title|version|at)$/i;
const SETTING_LINE = /^\s*(?:[-*]\s+)?`?([A-Za-z][A-Za-z0-9_.-]{2,40})`?\s*[:=]\s*`?([^`\n]{1,40}?)`?\s*$/;

export interface MemoryNoteInput {
  path: string;
  content: string;
  modifiedAt?: number;
}

/** The notes for each memory that has any, keyed by its path. */
export async function memoryNotes(root: string, memories: MemoryNoteInput[]): Promise<Map<string, string[]>> {
  const notes = new Map<string, string[]>();
  const add = (memoryPath: string, note: string) => notes.set(memoryPath, [...(notes.get(memoryPath) ?? []), note]);
  for (const memory of memories) {
    for (const name of await missingPaths(root, memory.content)) {
      add(memory.path, `It names ${name}, which is not in the project now. Check it before relying on it.`);
    }
  }
  for (const [key, values] of settingsByKey(memories)) {
    if (new Set(values.map((value) => value.normalised)).size < 2) continue;
    for (const own of values) {
      const others = values.filter((other) => other.normalised !== own.normalised);
      const described = others.map((other) => `"${other.raw}" in ${other.path} (changed ${dateText(other.modifiedAt)})`).join(' and ');
      add(own.path, `It sets ${key} to "${own.raw}" (changed ${dateText(own.modifiedAt)}), but ${described} sets it differently. One may be out of date.`);
    }
  }
  return notes;
}

/** Paths named in a memory that are clearly inside the project and not there. Only a stat is made. */
async function missingPaths(root: string, content: string): Promise<string[]> {
  const found = new Set<string>();
  for (const line of content.split(/\r?\n/)) {
    if (NOT_A_CLAIM.test(line)) continue;
    for (const token of line.matchAll(/`([^`\n]+)`|(\S+)/g)) {
      const candidate = (token[1] ?? token[2] ?? '').replace(/^[("'[]+|[)"'\].,;:]+$/g, '');
      if (looksLikeProjectPath(candidate)) found.add(candidate);
    }
  }
  const missing: string[] = [];
  for (const candidate of Array.from(found).slice(0, MAX_PATHS_PER_MEMORY)) {
    const absolute = path.resolve(root, candidate);
    if (path.relative(root, absolute).startsWith('..') || path.isAbsolute(path.relative(root, absolute))) continue;
    const present = await fs.stat(absolute).then(() => true, (error: NodeJS.ErrnoException) => error.code !== 'ENOENT');
    if (present) continue;
    // Missing at the root may still be right in a package of a larger project: marked only when no known file ends with it.
    // With no file list at hand, nothing is marked.
    const known = await listRepositoryFiles(root).catch(() => [] as string[]);
    if (!known.length) continue;
    if (!known.some((file) => file === candidate || file.endsWith(`/${candidate}`))) missing.push(candidate);
  }
  return missing;
}

/** A relative path with at least one folder and a code or document extension, and no pattern, URL, variable or home folder. */
function looksLikeProjectPath(text: string): boolean {
  if (!text || text.includes('://') || /[*{}<>$~?|@\\]/.test(text) || text.startsWith('/') || text.includes('..')) return false;
  if (!/^[\w.-]+(\/[\w.-]+)+\.[A-Za-z0-9]{1,8}$/.test(text)) return false;
  return CODE_EXTENSIONS.has(text.slice(text.lastIndexOf('.') + 1).toLowerCase());
}

interface SettingValue {
  path: string;
  raw: string;
  normalised: string;
  modifiedAt?: number;
}

/** Each setting line of each memory, grouped by the setting's name. Only names given in more than one memory matter. */
function settingsByKey(memories: MemoryNoteInput[]): Map<string, SettingValue[]> {
  const byKey = new Map<string, SettingValue[]>();
  for (const memory of memories) {
    for (const line of memory.content.split(/\r?\n/)) {
      if (NOT_A_CLAIM.test(line)) continue;
      const match = SETTING_LINE.exec(line);
      if (!match) continue;
      const key = match[1]!.toLowerCase();
      const raw = match[2]!.trim();
      if (CHANGING_KEYS.test(key) || !raw || /\d{4}-\d{2}-\d{2}/.test(raw) || /^[\d.,\s]+$/.test(raw)) continue;
      const list = byKey.get(key) ?? [];
      list.push({ path: memory.path, raw, normalised: raw.toLowerCase().replace(/^["']|["']$/g, ''), modifiedAt: memory.modifiedAt });
      byKey.set(key, list);
    }
  }
  // A setting given twice in one memory is that memory's own business, not a conflict between two.
  for (const [key, values] of byKey) {
    const files = new Set(values.map((value) => value.path));
    if (files.size < 2) byKey.delete(key);
    else byKey.set(key, values);
  }
  return byKey;
}

function dateText(modifiedAt?: number): string {
  return modifiedAt === undefined ? 'date unknown' : new Date(modifiedAt).toISOString().slice(0, 10);
}
