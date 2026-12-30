import { createHash, randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { processShared } from '@/lib/processShared';
import { projectStatePath } from '@/lib/code-space/projectStateDir';
import { redactSecretText } from '@/lib/security/secrets';
import { writeFileAtomic } from '../atomicWrite';
import { parseSkillDocument, SKILL_NAME_PATTERN, MAX_SKILL_DESCRIPTION_CHARS } from '../skillFormat';
import { PROJECT_SKILL_DIR } from '../skillLoader';

/**
 * What a finished run taught this project: proposals waiting for a person, the lessons they approved, and the
 * fingerprints of what they rejected. It lives in the project's state folder, outside the repository, so a lesson
 * is never committed by accident and never joins the instruction trust unit. Every list is bounded.
 */

export const MAX_PENDING_PROPOSALS = 20;
export const MAX_LESSONS = 40;
export const MAX_REJECTED = 300;
export const MAX_LESSON_CHARS = 300;
export const MAX_SKILL_BODY_CHARS = 6_000;
export const MAX_LISTED_FILES = 30;
/** Total size of the approved lessons added to a later run's context. */
export const MAX_LESSON_CONTEXT_CHARS = 2_000;

export interface Lesson {
  id: string;
  text: string;
  runId: string;
  createdAt: number;
  updatedAt: number;
}

export interface SkillDraft {
  name: string;
  description: string;
  body: string;
}

export type LearningItem =
  | { id: string; kind: 'lesson'; text: string; fingerprint: string }
  | { id: string; kind: 'skill'; name: string; description: string; body: string; content: string; fingerprint: string }
  /** A run's wish to save a project memory. Written only when a person approves it. */
  | { id: string; kind: 'memory'; path: string; content: string; reason: string; fingerprint: string };

export interface LearningProposal {
  id: string;
  runId: string;
  createdAt: number;
  /** The files the run changed, so the person can see where a lesson came from. */
  files: string[];
  items: LearningItem[];
}

export interface LearningStore {
  proposals: LearningProposal[];
  lessons: Lesson[];
  /** Fingerprints of items never to propose again: rejected, deleted, or replaced by an edit or an approval. */
  rejected: string[];
  /** When each project memory was last given to a run or read, by its path. Bounded to the newest MAX_MEMORY_USE. */
  memoryUse: Record<string, number>;
}

export interface ProposalInput {
  runId: string;
  files: string[];
  lessons: string[];
  skill?: SkillDraft | null;
}

const EMPTY: LearningStore = { proposals: [], lessons: [], rejected: [], memoryUse: {} };

export const MAX_MEMORY_USE = 200;
/** A memory write held for a decision is refused above this size, so a person can read all of it before approving. */
export const MAX_MEMORY_PROPOSAL_CHARS = 12_000;

export function learningStorePath(root: string): string {
  return projectStatePath(root, 'learning', 'learning.json');
}

/** Collapses text to one line, removes secrets and control characters, and clips it. */
export function cleanText(text: string, max: number): string {
  const oneLine = redactSecretText(text).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return oneLine.length > max ? `${oneLine.slice(0, max - 1)}…` : oneLine;
}

/** Same meaning, same fingerprint: case and spacing do not make a rejected lesson new again. */
export function fingerprint(kind: 'lesson' | 'skill' | 'memory', text: string): string {
  const normal = text.toLowerCase().replace(/\s+/g, ' ').trim();
  return createHash('sha256').update(`${kind}\n${normal}`).digest('hex').slice(0, 24);
}

export function newId(prefix: string): string {
  return `${prefix}_${randomBytes(6).toString('hex')}`;
}

export async function readLearningStore(root: string): Promise<LearningStore> {
  let raw: unknown;
  try {
    raw = JSON.parse(await fs.readFile(learningStorePath(root), 'utf8'));
  } catch {
    return structuredClone(EMPTY);
  }
  // A damaged or hand-edited file is read as far as it makes sense, and never trusted beyond its shape.
  const value = (raw && typeof raw === 'object' ? raw : {}) as Partial<LearningStore>;
  return {
    proposals: Array.isArray(value.proposals) ? value.proposals.filter(isProposal).slice(-MAX_PENDING_PROPOSALS) : [],
    lessons: Array.isArray(value.lessons) ? value.lessons.filter(isLesson).slice(0, MAX_LESSONS) : [],
    rejected: Array.isArray(value.rejected) ? value.rejected.filter((item): item is string => typeof item === 'string').slice(-MAX_REJECTED) : [],
    memoryUse: isUsageRecord(value.memoryUse) ? value.memoryUse : {},
  };
}

function isUsageRecord(value: unknown): value is Record<string, number> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value) && Object.values(value).every((item) => typeof item === 'number'));
}

/** When each project memory was last used, by path. A memory with no record counts from its file's last change. */
export async function readMemoryUse(root: string): Promise<Record<string, number>> {
  return (await readLearningStore(root)).memoryUse;
}

/** Notes that the given memories were used at this time. Only the newest MAX_MEMORY_USE paths are kept. */
export async function recordMemoryUse(root: string, paths: string[], at: number): Promise<void> {
  if (!paths.length) return;
  await updateLearningStore(root, async (store) => {
    for (const memoryPath of paths) store.memoryUse[memoryPath] = at;
    const newest = Object.entries(store.memoryUse).sort((a, b) => b[1] - a[1]).slice(0, MAX_MEMORY_USE);
    store.memoryUse = Object.fromEntries(newest);
  });
}

function isProposal(value: unknown): value is LearningProposal {
  const item = value as LearningProposal;
  return Boolean(item && typeof item.id === 'string' && typeof item.runId === 'string' && Array.isArray(item.items) && Array.isArray(item.files));
}

function isLesson(value: unknown): value is Lesson {
  const item = value as Lesson;
  return Boolean(item && typeof item.id === 'string' && typeof item.text === 'string' && typeof item.runId === 'string');
}

// One writer at a time per project: two runs finishing together, or a person deciding while a run ends, must not lose each other's edits.
const queues = processShared('learningStore.queues', () => new Map<string, Promise<unknown>>());

/** Runs a read-modify-write of the store, one after another for each project. */
export function updateLearningStore<T>(root: string, work: (store: LearningStore) => Promise<T>): Promise<T> {
  const key = path.resolve(root);
  const previous = queues.get(key) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(async () => {
    const store = await readLearningStore(root);
    const result = await work(store);
    await writeFileAtomic(learningStorePath(root), `${JSON.stringify(store, null, 2)}\n`, 0o600);
    return result;
  });
  queues.set(key, next.catch(() => undefined));
  return next;
}

/** Whether a skill name is already live or waiting in quarantine. A draft never replaces either. */
export async function skillNameTaken(root: string, name: string): Promise<boolean> {
  const live = path.join(root, PROJECT_SKILL_DIR, name);
  const pending = path.join(root, PROJECT_SKILL_DIR, '_pending', name);
  const exists = (target: string) => fs.lstat(target).then(() => true, () => false);
  return (await exists(live)) || (await exists(pending));
}

/** The SKILL.md text for a draft, checked by the same parser that loads skills. A draft that would not load is refused. */
export function buildSkillDocument(draft: SkillDraft): { ok: true; content: string } | { ok: false; reason: string } {
  // A description that starts with a quote or bracket would not parse as plain frontmatter; the skill is dropped rather than rewritten.
  const description = cleanText(draft.description, MAX_SKILL_DESCRIPTION_CHARS);
  const body = redactSecretText(draft.body).replace(/\r\n?/g, '\n').trim().slice(0, MAX_SKILL_BODY_CHARS);
  if (!SKILL_NAME_PATTERN.test(draft.name)) return { ok: false, reason: 'The skill name is not valid.' };
  if (!description || !body) return { ok: false, reason: 'The skill needs a description and a body.' };
  // A skill is text the agent reads. A script line would make it an executable in disguise, so it is refused.
  if (/^#!/m.test(body)) return { ok: false, reason: 'A skill draft cannot contain a script line.' };
  const content = `---\nname: ${draft.name}\ndescription: ${description}\n---\n\n${body}\n`;
  const parsed = parseSkillDocument(content);
  if (!parsed.ok) return { ok: false, reason: parsed.reason };
  return { ok: true, content };
}

/**
 * Adds one run's proposals. Anything already rejected, already approved or already waiting is left out. Returns null
 * when nothing new is left, so an empty answer stores nothing.
 */
export async function addProposal(root: string, input: ProposalInput): Promise<LearningProposal | null> {
  const lessonTexts = input.lessons.slice(0, 3).map((text) => cleanText(text, MAX_LESSON_CHARS)).filter(Boolean);
  const skill = input.skill ? buildSkillDocument(input.skill) : null;
  const skillOk = skill?.ok === true;
  // A name that is already live or waiting is never replaced, so the draft is left out rather than overwritten.
  const skillFree = skillOk && input.skill ? !(await skillNameTaken(root, input.skill.name)) : false;

  return updateLearningStore(root, async (store) => {
    const seen = new Set<string>([...store.rejected, ...store.lessons.map((lesson) => fingerprint('lesson', lesson.text)), ...store.proposals.flatMap((proposal) => proposal.items.map((item) => item.fingerprint))]);
    const items: LearningItem[] = [];
    for (const text of lessonTexts) {
      const fp = fingerprint('lesson', text);
      if (seen.has(fp)) continue;
      seen.add(fp);
      items.push({ id: newId('item'), kind: 'lesson', text, fingerprint: fp });
    }
    if (skill?.ok && input.skill && skillFree) {
      const fp = fingerprint('skill', input.skill.name);
      if (!seen.has(fp)) {
        items.push({
          id: newId('item'),
          kind: 'skill',
          name: input.skill.name,
          description: cleanText(input.skill.description, MAX_SKILL_DESCRIPTION_CHARS),
          body: redactSecretText(input.skill.body).replace(/\r\n?/g, '\n').trim().slice(0, MAX_SKILL_BODY_CHARS),
          content: skill.content,
          fingerprint: fp,
        });
      }
    }
    if (!items.length) return null;
    const proposal: LearningProposal = {
      id: newId('prop'),
      runId: input.runId,
      createdAt: Date.now(),
      files: input.files.slice(0, MAX_LISTED_FILES).map((file) => cleanText(file, 200)),
      items,
    };
    store.proposals.push(proposal);
    store.proposals = store.proposals.slice(-MAX_PENDING_PROPOSALS);
    return proposal;
  });
}

/**
 * Holds a memory a run wants to save as a proposal, like a lesson: nothing is written until a person approves it. Returns
 * null when the same memory has been held, approved or rejected before.
 */
export async function addMemoryProposal(root: string, input: { runId: string; path: string; content: string; reason: string }): Promise<LearningProposal | null> {
  const content = redactSecretText(input.content).replace(/\r\n?/g, '\n').trim();
  const reason = cleanText(input.reason, MAX_LESSON_CHARS);
  return updateLearningStore(root, async (store) => {
    const fp = fingerprint('memory', `${input.path}\n${content}`);
    const seen = new Set<string>([...store.rejected, ...store.lessons.map((lesson) => fingerprint('lesson', lesson.text)), ...store.proposals.flatMap((proposal) => proposal.items.map((item) => item.fingerprint))]);
    if (seen.has(fp)) return null;
    const proposal: LearningProposal = {
      id: newId('prop'),
      runId: input.runId,
      createdAt: Date.now(),
      files: [cleanText(input.path, 200)],
      items: [{ id: newId('item'), kind: 'memory', path: input.path, content, reason, fingerprint: fp }],
    };
    store.proposals.push(proposal);
    store.proposals = store.proposals.slice(-MAX_PENDING_PROPOSALS);
    return proposal;
  });
}

/** Words that say nothing about a request's subject, so sharing one is not a match. */
const COMMON_WORDS = new Set('all and any are but can did does fix for from get had has have how into its make new not now off one our out please run see set should that the their them then there these they this use was were what when where which who will with you your'.split(' '));

/** The telling words of a text, whole and in lower case. */
function wordsOf(text: string): Set<string> {
  return new Set(text.toLowerCase().split(/[^\p{L}\p{N}_-]+/u).filter((word) => word.length > 2 && !COMMON_WORDS.has(word)));
}

/**
 * Approved lessons as plain lines for a later run's context, oldest first, within the size limit. Lessons that share a word
 * with the request come first, then the newest. A lesson too long for what is left is skipped, and older ones still count.
 */
export async function approvedLessonLines(root: string, request = ''): Promise<string[]> {
  const store = await readLearningStore(root);
  const terms = wordsOf(request);
  const candidates = store.lessons
    .map((lesson, index) => {
      const line = cleanText(lesson.text, MAX_LESSON_CHARS);
      const words = wordsOf(line);
      const matches = [...terms].filter((term) => words.has(term)).length;
      return { index, line, matches };
    })
    .filter((item) => item.line)
    .sort((a, b) => b.matches - a.matches || b.index - a.index);
  const kept: Array<{ index: number; line: string }> = [];
  let size = 0;
  for (const item of candidates) {
    if (size + item.line.length > MAX_LESSON_CONTEXT_CHARS) continue;
    kept.push(item);
    size += item.line.length;
  }
  return kept.sort((a, b) => a.index - b.index).map((item) => item.line);
}

export async function updateLesson(root: string, lessonId: string, text: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  const clean = cleanText(text, MAX_LESSON_CHARS);
  if (!clean) return { ok: false, reason: 'A lesson cannot be empty.' };
  return updateLearningStore(root, async (store) => {
    const lesson = store.lessons.find((item) => item.id === lessonId);
    if (!lesson) return { ok: false as const, reason: 'That lesson is gone.' };
    // The wording it had is retired too, so an edited lesson does not come back in its old form.
    rememberRejected(store, fingerprint('lesson', lesson.text));
    lesson.text = clean;
    lesson.updatedAt = Date.now();
    return { ok: true as const };
  });
}

/** Deleting a lesson also rejects it, so the same run does not propose it again. */
export async function deleteLesson(root: string, lessonId: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  return updateLearningStore(root, async (store) => {
    const lesson = store.lessons.find((item) => item.id === lessonId);
    if (!lesson) return { ok: false as const, reason: 'That lesson is gone.' };
    store.lessons = store.lessons.filter((item) => item.id !== lessonId);
    rememberRejected(store, fingerprint('lesson', lesson.text));
    return { ok: true as const };
  });
}

/** Adds a fingerprint to the rejected list, keeping only the newest MAX_REJECTED. */
export function rememberRejected(store: LearningStore, value: string): void {
  if (!store.rejected.includes(value)) store.rejected.push(value);
  store.rejected = store.rejected.slice(-MAX_REJECTED);
}

/** Removes one item from its proposal, and the proposal itself once it has no items left. */
export function removeItem(store: LearningStore, proposalId: string, itemId: string): LearningItem | null {
  const proposal = store.proposals.find((item) => item.id === proposalId);
  if (!proposal) return null;
  const item = proposal.items.find((candidate) => candidate.id === itemId) ?? null;
  if (!item) return null;
  proposal.items = proposal.items.filter((candidate) => candidate.id !== itemId);
  if (!proposal.items.length) store.proposals = store.proposals.filter((candidate) => candidate.id !== proposalId);
  return item;
}
