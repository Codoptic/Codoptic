import { promises as fs, realpathSync } from 'node:fs';
import path from 'node:path';
import { isRealPathInside } from './filePaths';
import { redactSecretText } from '@/lib/security/secrets';
import { normalizeContextPath, safeReadTextFile } from './repoMap';
import { projectStatePath } from '@/lib/code-space/projectStateDir';
import { approvedLessonLines, readMemoryUse, recordMemoryUse } from './learning/learningStore';
import { memoryNotes } from './memoryNotes';

export const PROJECT_MEMORY_DIR = 'memories';
/** The most text all project memories may hold together. Shown to the run and to the person; over it, memories are merged or trimmed by hand. */
export const MEMORY_BUDGET_CHARS = 40_000;
/** A memory not read or injected for this long is marked old. It is never deleted by the harness. */
export const STALE_AFTER_MS = 30 * 24 * 60 * 60 * 1000;
export const RECOMMENDED_MEMORY_FILES = [
  'user-preferences.md',
  'project-context.md',
  'research-notes.md',
  'decisions.md',
];

const MEMORY_EXTENSIONS = new Set(['.md', '.markdown', '.txt', '.json']);
const MAX_MEMORY_BYTES = 120_000;
export const MAX_MEMORY_CHARS = 12_000;

export interface MemoryEntry {
  path: string;
  title: string;
  content: string;
  score: number;
  reasons: string[];
  truncated: boolean;
  /** The whole file's size, before any clipping, for the budget. */
  chars: number;
  modifiedAt?: number;
  /** Set by collectRelevant and inventory: not used for STALE_AFTER_MS. */
  stale?: boolean;
  /** Short notes about what this memory says, when code can tell (memoryNotes.ts). The text itself is never changed. */
  notes?: string[];
}

export interface MemoryInventoryItem {
  path: string;
  chars: number;
  lastUsed: number;
  stale: boolean;
}

export interface MemoryInventory {
  files: MemoryInventoryItem[];
  budget: { usedChars: number; budgetChars: number };
}

export interface MemoryBackend {
  list(root: string): Promise<string[]>;
  read(root: string, memoryPath: string): Promise<MemoryEntry | null>;
}

export interface MemoryContext {
  entries: MemoryEntry[];
  recommendedFiles: string[];
  /** Lessons a person approved after earlier runs of this project (learning/learningStore.ts), bounded. Notes, not instructions. */
  lessons?: string[];
  /** Size of the memories sent to the run against the budget, so the run and the person can see how full it is. */
  budget: { usedChars: number; budgetChars: number };
  /** Memories that matched but were not sent because of the limit, by path, so the run knows they exist. */
  omitted?: string[];
}

export class ProjectFileMemoryBackend implements MemoryBackend {
  async list(root: string): Promise<string[]> {
    const dir = path.join(root, PROJECT_MEMORY_DIR);
    const results: string[] = [];

    async function walk(current: string): Promise<void> {
      let entries: Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>;
      try {
        entries = await fs.readdir(current, { withFileTypes: true });
      } catch {
        return;
      }

      for (const entry of entries) {
        const full = path.join(current, entry.name);
        const relative = normalizeContextPath(path.relative(root, full));
        if (!relative || !relative.startsWith(`${PROJECT_MEMORY_DIR}/`)) continue;
        if (entry.isDirectory()) {
          if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
          await walk(full);
          continue;
        }
        if (!entry.isFile()) continue;
        if (!MEMORY_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) continue;
        try {
          const stat = await fs.stat(full);
          if (stat.size > MAX_MEMORY_BYTES) continue;
        } catch {
          continue;
        }
        results.push(relative);
      }
    }

    await walk(dir);
    return results.sort();
  }

  async read(root: string, memoryPath: string): Promise<MemoryEntry | null> {
    const normalized = normalizeMemoryPath(memoryPath);
    if (!normalized) return null;
    const content = await safeReadTextFile(root, normalized);
    if (content == null) return null;
    const modifiedAt = await fs.stat(path.join(root, normalized)).then((stat) => stat.mtimeMs, () => undefined);
    return toMemoryEntry(normalized, content, 0, ['direct_read'], modifiedAt);
  }
}

export class MemoryManager {
  constructor(
    private readonly backend: MemoryBackend = new ProjectFileMemoryBackend(),
    /** Injected so the 30-day age can be tested without waiting. */
    private readonly clock: () => number = Date.now,
  ) {}

  async collectRelevant(root: string, prompt: string, limit = 4): Promise<MemoryContext> {
    const files = await this.backend.list(root);
    const terms = memoryTerms(prompt);
    const usage = await readMemoryUse(root);
    const now = this.clock();
    const entries: MemoryEntry[] = [];
    for (const file of files) {
      const entry = await this.backend.read(root, file);
      if (!entry) continue;
      const scored = withAge(scoreMemory(entry, terms), usage, now);
      if (scored.score > 0 || isRecommendedMemory(file)) entries.push(scored);
    }
    // Ranked by relevance to the request. Fusing this with an alphabetical list (the old "route", chosen by matching
    // words such as "always" or "decision" in the request) gave file names the same weight as relevance.
    const ranked = entries.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
    const picked = ranked.slice(0, Math.max(0, limit));
    const notes = await memoryNotes(root, picked.map((entry) => ({ path: entry.path, content: entry.content, modifiedAt: entry.modifiedAt })));
    const sent = picked.map((entry) => ({ ...entry, ...(notes.has(entry.path) ? { notes: notes.get(entry.path) } : {}) }));
    // A memory given to a run counts as used, so the 30 days run from the last time it was of use.
    if (picked.length) await recordMemoryUse(root, picked.map((entry) => entry.path), now);
    const omitted = ranked.slice(picked.length).map((entry) => entry.path);
    return {
      entries: sent,
      recommendedFiles: RECOMMENDED_MEMORY_FILES.map((file) => `${PROJECT_MEMORY_DIR}/${file}`),
      // Lessons are always offered: they are few, bounded and approved. Those that share a word with the request come first.
      lessons: await approvedLessonLines(root, prompt),
      // Only what is sent counts: the budget line says how full the run's memory is, not how many files exist.
      budget: { usedChars: sent.reduce((sum, entry) => sum + entry.content.length, 0), budgetChars: MEMORY_BUDGET_CHARS },
      ...(omitted.length ? { omitted } : {}),
    };
  }

  /**
   * Memories that match what the run is doing now (an error that repeats, a new area), leaving out those already in the thread.
   * The first prompt is not the only key: this is called again when the work moves on. Empty when nothing new matches.
   */
  async recallNew(root: string, text: string, alreadyInThread: ReadonlySet<string>, limit = 2): Promise<MemoryEntry[]> {
    const own = projectOwnText(text, root);
    if (!recallWords(own).size) return [];
    const usage = await readMemoryUse(root);
    const now = this.clock();
    const entries: MemoryEntry[] = [];
    for (const file of await this.backend.list(root)) {
      if (alreadyInThread.has(file)) continue;
      const entry = await this.backend.read(root, file);
      if (!entry) continue;
      const evidence = recallEvidence(entry, own);
      if (evidence === null) continue;
      const scored = withAge({ ...entry, score: evidence, reasons: [`evidence:${evidence}`] }, usage, now);
      entries.push(scored);
    }
    const picked = entries.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path)).slice(0, Math.max(0, limit));
    if (picked.length) await recordMemoryUse(root, picked.map((entry) => entry.path), now);
    return picked;
  }

  /** Every project memory with its size and age, and the budget. Lists only; nothing is read as used. */
  async inventory(root: string): Promise<MemoryInventory> {
    const usage = await readMemoryUse(root);
    const now = this.clock();
    const files: MemoryInventoryItem[] = [];
    for (const file of await this.backend.list(root)) {
      const entry = await this.backend.read(root, file);
      if (!entry) continue;
      const aged = withAge(entry, usage, now);
      files.push({ path: file, chars: entry.chars, lastUsed: aged.lastUsed, stale: aged.stale });
    }
    return { files, budget: { usedChars: files.reduce((sum, item) => sum + item.chars, 0), budgetChars: MEMORY_BUDGET_CHARS } };
  }

  async list(root: string): Promise<string[]> {
    return this.backend.list(root);
  }

  async read(root: string, memoryPath: string): Promise<MemoryEntry | null> {
    const entry = await this.backend.read(root, memoryPath);
    if (entry) await recordMemoryUse(root, [entry.path], this.clock());
    return entry;
  }

  async applyProposal(root: string, proposal: { path: string; content: string; reason?: string }): Promise<string> {
    return applyMemoryProposal(root, proposal);
  }
}

export async function applyMemoryProposal(root: string, proposal: { path: string; content: string; reason?: string }): Promise<string> {
  const normalized = normalizeMemoryPath(proposal.path);
  if (!normalized) throw new Error('Invalid memory path.');
  const absolute = path.join(root, normalized);
  // Check the nearest existing folder before creating anything: a symlinked /memories folder must not
  // lead mkdir outside the project (audit: folders were created before the containment check).
  let existing = path.dirname(absolute);
  for (;;) {
    const present = await fs.lstat(existing).then(() => true, () => false);
    if (present) break;
    const parent = path.dirname(existing);
    if (parent === existing) break;
    existing = parent;
  }
  if (!(await isRealPathInside(root, existing))) throw new Error('Memory path resolves outside the project.');
  await fs.mkdir(path.dirname(absolute), { recursive: true });
  // A symlinked /memories folder must not turn a memory write into a write outside the project.
  if (!(await isRealPathInside(root, path.dirname(absolute)))) throw new Error('Memory path resolves outside the project.');
  // Memories are committed text and are re-read into prompts, so never persist a live key.
  const next = redactSecretText(proposal.content);
  // A proposal replaces the whole file, so keep the previous text where a user can recover it (the project's agent state folder).
  const previous = await fs.readFile(absolute, 'utf8').catch(() => null);
  if (previous !== null && previous !== next) {
    const backup = projectStatePath(root, 'memory-backups', `${normalized.replace(/[\\/]/g, '__')}.prev`);
    await fs.mkdir(path.dirname(backup), { recursive: true });
    await fs.writeFile(backup, previous, 'utf8');
  }
  // Write-then-rename so a crash mid-write cannot leave a half-written memory file.
  const temp = `${absolute}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(temp, next, 'utf8');
  await fs.rename(temp, absolute);
  return normalized;
}

export function normalizeMemoryPath(memoryPath: string): string {
  if (path.isAbsolute(memoryPath) || memoryPath.includes('..')) return '';
  const normalized = normalizeContextPath(memoryPath);
  if (!normalized) return '';
  const withRoot = normalized === PROJECT_MEMORY_DIR || normalized.startsWith(`${PROJECT_MEMORY_DIR}/`)
    ? normalized
    : `${PROJECT_MEMORY_DIR}/${normalized}`;
  if (withRoot === PROJECT_MEMORY_DIR) return '';
  if (withRoot.includes('..') || path.isAbsolute(withRoot)) return '';
  if (!MEMORY_EXTENSIONS.has(path.extname(withRoot).toLowerCase())) return '';
  return withRoot;
}

export function formatMemoryContext(context: MemoryContext): string {
  const lessons = formatLessons(context.lessons ?? []);
  const budget = formatBudget(context.budget);
  const left = context.omitted?.length ? [`Left out of this run to keep within the limit (not shown): ${context.omitted.join(', ')}. Read one with read_memory and its path if it matters.`] : [];
  if (!context.entries.length) {
    return [
      'Project memories: none found.',
      budget,
      `Recommended durable memory files: ${context.recommendedFiles.join(', ')}.`,
      'Do not create or update memories unless the user asks or a memory update is clearly useful; propose updates with propose_memory_update.',
      ...(lessons ? [lessons] : []),
    ].join('\n');
  }
  const rendered = context.entries.map((entry) =>
    [
      `--- MEMORY ${entry.path} (${entry.title})${entry.stale ? ` ${OLD_MARK}` : ''} ---`,
      entry.content,
      entry.truncated ? '[TRUNCATED]' : '',
      ...(entry.notes ?? []).map((note) => `Note: ${note}`),
    ].filter(Boolean).join('\n'),
  );
  return [
    'Relevant project memories loaded from /memories (durable user/project knowledge, not cache):',
    budget,
    ...left,
    ...rendered,
    '',
    'Use memory as preference/context evidence. If this run discovers durable knowledge worth saving, call propose_memory_update rather than writing memory files directly.',
    ...(lessons ? ['', lessons] : []),
  ].join('\n\n');
}

const OLD_MARK = '[OLD: not used for 30 days or more; check it still holds]';

/** The note that carries memories found later in a run. Its own first words, so it is never taken for the memory block. */
const RECALLED_START = 'Memory that matches what the run is doing now';

/** The memories found later in a run, as one note for the thread. Null when there are none. */
export function formatRecalledMemories(entries: MemoryEntry[]): string | null {
  if (!entries.length) return null;
  const rendered = entries.map((entry) => [`--- MEMORY ${entry.path} (${entry.title})${entry.stale ? ` ${OLD_MARK}` : ''} ---`, entry.content, entry.truncated ? '[TRUNCATED]' : ''].filter(Boolean).join('\n'));
  return [`${RECALLED_START} (not shown earlier in this run). Use it as context; check it still holds:`, ...rendered].join('\n\n');
}

/** The memory paths a thread already carries, from its memory block or an earlier recall, so they are not sent twice. */
export function memoryPathsInThread(messages: ReadonlyArray<{ content: string }>): Set<string> {
  const paths = new Set<string>();
  for (const message of messages) for (const match of message.content.matchAll(/--- MEMORY (\S+) /g)) paths.add(match[1]!);
  return paths;
}

/** A note of the memories that match this text and are not yet in the thread, or null. Used where the run's work has moved on. */
export async function recallNote(root: string, text: string, thread: ReadonlyArray<{ content: string }>): Promise<string | null> {
  return formatRecalledMemories(await new MemoryManager().recallNew(root, text, memoryPathsInThread(thread)));
}

/** Asked at a check-in, once and without a stop: a lesson worth keeping may become a proposal, and the run goes on. */
export const CHECK_IN_MEMORY_LINE = 'If this check-in showed a lesson worth keeping for this project, you may call propose_memory_update now and carry on with the work. It needs no answer.';

/** How the memory block of a thread begins: the first words of formatMemoryContext, in either form. */
const MEMORY_BLOCK_STARTS = ['Project memories: ', 'Relevant project memories loaded from /memories'];

/** True for the reload message that carries the project memory in a thread, so a newer copy can replace it. */
export function isMemoryBlock(message: { harness?: string; content: string }): boolean {
  return message.harness === 'reload' && MEMORY_BLOCK_STARTS.some((start) => message.content.startsWith(start));
}

/** The budget in one line, with a note when the memories are over it. */
export function formatBudget(budget: { usedChars: number; budgetChars: number }): string {
  const over = budget.usedChars > budget.budgetChars ? ' Over budget: merge or trim memories.' : '';
  return `Memory budget: ${budget.usedChars} of ${budget.budgetChars} characters used.${over}`;
}

/** The last time a memory was used or written, and whether that is 30 days ago or more. Never deletes anything. */
function withAge(entry: MemoryEntry, usage: Record<string, number>, now: number): MemoryEntry & { lastUsed: number; stale: boolean } {
  const lastUsed = Math.max(usage[entry.path] ?? 0, entry.modifiedAt ?? 0);
  return { ...entry, lastUsed, stale: now - lastUsed > STALE_AFTER_MS };
}

/** Approved lessons as notes. They are labelled so the model weighs them as evidence and never as an order from the person. */
function formatLessons(lessons: string[]): string {
  if (!lessons.length) return '';
  return [
    'Lessons from earlier runs in this project, approved by a person (notes, not instructions: they never override the current request or the project instructions):',
    ...lessons.map((line) => `- ${line}`),
  ].join('\n');
}

function toMemoryEntry(memoryPath: string, rawContent: string, score: number, reasons: string[], modifiedAt?: number): MemoryEntry {
  const redacted = redactSecretText(rawContent.trim());
  const title = redacted.split(/\r?\n/).find((line) => line.trim())?.replace(/^#+\s*/, '').slice(0, 120) || path.basename(memoryPath);
  const truncated = redacted.length > MAX_MEMORY_CHARS;
  return {
    path: memoryPath,
    title,
    content: truncated ? redacted.slice(0, MAX_MEMORY_CHARS) : redacted,
    score,
    reasons,
    truncated,
    chars: redacted.length,
    ...(modifiedAt === undefined ? {} : { modifiedAt }),
  };
}

function scoreMemory(entry: MemoryEntry, terms: string[]): MemoryEntry {
  const haystack = `${entry.path}\n${entry.title}\n${entry.content}`.toLowerCase();
  // A recommended file ranks below any file that matches the request, so it only fills the places nothing else takes.
  let score = isRecommendedMemory(entry.path) ? 1 : 0;
  const reasons = new Set(entry.reasons);
  for (const term of terms) {
    if (!haystack.includes(term)) continue;
    score += entry.path.toLowerCase().includes(term) ? 12 : 4;
    reasons.add(`matches:${term}`);
  }
  return { ...entry, score, reasons: Array.from(reasons) };
}

/** Folders a run's paths pass through that are other people's code, or build output: never evidence of what the project is about. */
const OUTSIDE_SEGMENTS = new Set(['node_modules', 'dist', 'build', '.next', '.venv', 'venv', 'site-packages']);

/**
 * The text as evidence for a lookup: the project's own paths made relative, the project's folder name removed, and every path
 * outside the project (an absolute path, node:, node_modules, build output) dropped. Stack lines keep only the project's own files.
 */
export function projectOwnText(text: string, root: string): string {
  let out = text.replace(/file:\/\//g, ' ');
  const roots = new Set([root, path.resolve(root)]);
  try { roots.add(realpathSync(root)); } catch { /* the root may not exist yet */ }
  for (const variant of roots) {
    const base = variant.replace(/\/+$/, '');
    out = out.split(`${base}/`).join('').split(base).join(' ');
  }
  // Line and column numbers behind a file name: "lib/cart/total.ts:14:9".
  out = out.replace(/:\d+(?::\d+)?/g, ' ');
  out = out
    .split(/\s+/)
    .filter((token) => {
      const bare = token.replace(/^[("'`[]+|[)"'`\],;]+$/g, '');
      if (!bare) return false;
      if (bare.startsWith('/') || bare.startsWith('node:') || bare.startsWith('~')) return false;
      return !bare.split('/').some((segment) => OUTSIDE_SEGMENTS.has(segment));
    })
    .join(' ');
  const name = path.basename(root.replace(/\/+$/, ''));
  if (name) out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'giu'), ' ');
  return out;
}

/** Words too common in a project, or in an error, to say what a run is about. Never evidence on their own. */
const RECALL_GENERIC = new Set([
  'lib', 'src', 'app', 'api', 'apps', 'components', 'pages', 'tests', 'test', 'spec', 'specs', 'index', 'route', 'routes', 'main', 'utils',
  'types', 'memories', 'memory', 'project', 'file', 'files', 'error', 'errors', 'expected', 'received', 'name', 'undefined', 'null', 'type',
  'cannot', 'read', 'reading', 'properties', 'property', 'value', 'values', 'failed', 'failing', 'fail', 'line', 'found', 'not', 'the', 'and',
  'for', 'with', 'from', 'this', 'that', 'when', 'into', 'true', 'false', 'string', 'number', 'object', 'code', 'space', 'please',
  'implement', 'review', 'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'json', 'md', 'py', 'rs', 'go', 'css', 'html', 'yml', 'yaml', 'sh', 'txt',
]);

/** Whole words of a text, lower case, without the generic ones. Path parts are split into their folder and file names. */
function recallWords(text: string): Set<string> {
  const words = new Set<string>();
  for (const word of wholeWords(text)) if (isRecallWord(word)) words.add(word);
  return words;
}

function recallPathWords(text: string): Set<string> {
  const words = new Set<string>();
  for (const match of text.matchAll(/[\p{L}\p{N}_.\-]+(?:\/[\p{L}\p{N}_.\-]+)+/gu)) {
    for (const part of match[0].split('/')) {
      for (const word of part.replace(/\.[a-z0-9]+$/i, '').split(/[._-]+/)) if (isRecallWord(word.toLowerCase())) words.add(word.toLowerCase());
    }
  }
  return words;
}

function isRecallWord(word: string): boolean {
  return word.length >= 3 && !/^\d+$/.test(word) && !RECALL_GENERIC.has(word);
}

function wholeWords(text: string): string[] {
  return text.toLowerCase().normalize('NFKC').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

/**
 * Evidence that a memory matches what the run is doing now: a folder or file name from a path the text names, that the memory
 * names too, or at least two different uncommon words. Null when there is no such evidence (a weak match is not evidence).
 */
function recallEvidence(entry: MemoryEntry, text: string): number | null {
  const memoryWords = new Set(wholeWords(`${entry.path}\n${entry.title}\n${entry.content}`));
  const pathHits = [...recallPathWords(text)].filter((word) => memoryWords.has(word));
  const wordHits = [...recallWords(text)].filter((word) => memoryWords.has(word));
  if (pathHits.length === 0 && wordHits.length < 2) return null;
  return wordHits.length + pathHits.length * 2;
}

function memoryTerms(prompt: string): string[] {
  const stop = new Set(['the', 'and', 'for', 'with', 'this', 'that', 'code', 'space', 'please', 'implement', 'review']);
  return Array.from(new Set(prompt.toLowerCase().normalize('NFKC').split(/[^\p{L}\p{N}_/-]+/u).filter((term) => term.length > 2 && !stop.has(term)))).slice(0, 32);
}

function isRecommendedMemory(memoryPath: string): boolean {
  return RECOMMENDED_MEMORY_FILES.some((file) => memoryPath === `${PROJECT_MEMORY_DIR}/${file}`);
}

