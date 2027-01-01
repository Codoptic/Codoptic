import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ChatMessage } from '@/lib/agent/providers';
import { CONSTITUTION_HEADER, constitutionPrefix, REQUEST_CHARS, requestPartOf, withoutNewestNote } from './compactionEngine';

/**
 * The person's own messages, kept in full with the app's own state, one JSON line each, oldest first. A compaction shortens
 * the thread, so a message dropped from the middle would be gone for good; the file keeps it. Only when the summary has no room
 * for all of them is a copy put in the project's `.agent/` folder, where the agent can read it: a run that only reads leaves
 * nothing in the project. A message is kept once: each one is keyed by its text and its place among identical texts.
 */

/** The summary's room for the person's messages, in characters: the newest go in full within it. */
export const SUMMARY_PERSON_CHARS = 6_000;
const FOLDER = path.join('.agent', 'person-messages');

const digest = (text: string) => createHash('sha256').update(text).digest('hex');
export const personMessageFileName = (sessionId: string): string => `${digest(sessionId).slice(0, 24)}.jsonl`;
export const personMessageFile = (sessionId: string) => path.join(process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic', 'projects'), '_person-messages', personMessageFileName(sessionId));

interface Line { k: string; t: string }

async function readLines(file: string): Promise<Line[]> {
  let text: string;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch {
    return [];
  }
  const lines: Line[] = [];
  for (const row of text.split('\n')) {
    if (!row.trim()) continue;
    try {
      const parsed = JSON.parse(row) as Partial<Line>;
      if (typeof parsed.k === 'string' && typeof parsed.t === 'string') lines.push({ k: parsed.k, t: parsed.t });
    } catch {
      // A torn last line from a crash: the rest is still read.
    }
  }
  return lines;
}

/** Adds the messages the file does not have yet, in order. Returns how many were added. */
export async function recordPersonMessages(sessionId: string, messages: string[]): Promise<number> {
  const file = personMessageFile(sessionId);
  const have = new Set((await readLines(file)).map((line) => line.k));
  const seen = new Map<string, number>();
  const fresh: string[] = [];
  for (const text of messages) {
    const base = digest(text);
    const occurrence = seen.get(base) ?? 0;
    seen.set(base, occurrence + 1);
    const k = `${base}#${occurrence}`;
    if (have.has(k)) continue;
    have.add(k);
    fresh.push(JSON.stringify({ k, t: text }));
  }
  if (!fresh.length) return 0;
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await fs.appendFile(file, `${fresh.join('\n')}\n`, { mode: 0o600 });
  return fresh.length;
}

/** Every message kept for the conversation, oldest first. */
export async function readPersonMessages(sessionId: string): Promise<string[]> {
  return (await readLines(personMessageFile(sessionId))).map((line) => line.t);
}

/** Deletes what is kept for a conversation, when its history is deleted. */
export const forgetPersonMessages = (sessionId: string): Promise<void> => fs.rm(personMessageFile(sessionId), { force: true });

/** Puts the copy the agent reads in the project. The folder ignores itself, so the person's words never go into a commit. */
async function copyIntoProject(root: string, sessionId: string): Promise<boolean> {
  const folder = path.join(root, FOLDER);
  try {
    await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(path.join(folder, '.gitignore'), '*\n');
    await fs.copyFile(personMessageFile(sessionId), path.join(folder, personMessageFileName(sessionId)));
    return true;
  } catch {
    return false;
  }
}

/**
 * The summary's share of the person's messages: the newest in full within the budget (the latest always), and a pointer to the
 * file for the rest. `file` is the project-relative path the agent reads.
 */
export async function summaryPersonMessages(root: string, sessionId: string, budget = SUMMARY_PERSON_CHARS, exclude?: string): Promise<{ summary: string[]; file: string }> {
  // `exclude` is a message the summary leaves out on purpose (the brief, which the seed carries): it takes no room and is not counted.
  const all = (await readPersonMessages(sessionId)).filter((text) => text !== exclude);
  const file = path.join(FOLDER, personMessageFileName(sessionId));
  const chosen: string[] = [];
  let used = 0;
  for (let index = all.length - 1; index >= 0; index -= 1) {
    const text = all[index]!;
    if (chosen.length && used + text.length > budget) break;
    chosen.unshift(text);
    used += text.length;
  }
  const omitted = all.length - chosen.length;
  const pointer = omitted > 0 && (await copyIntoProject(root, sessionId)) ? [`[${omitted} earlier message${omitted === 1 ? '' : 's'} from the person ${omitted === 1 ? 'is' : 'are'} kept in full in ${file}, one JSON line each, oldest first. Read it when they matter.]`] : [];
  return { summary: [...pointer, ...chosen], file };
}

/** How much of each end of a brief is compared: the copy the seed clips keeps both ends and loses only its middle. */
const BRIEF_END_CHARS = 200;

/** Whether a logged line is this brief: the same request, or the request whose clipped copy the seed kept (same opening and same ending). */
function sameBrief(line: string, text: string): boolean {
  const request = requestPartOf(text).trim();
  const kept = line.trim();
  if (kept === request) return true;
  return request.length > 2 * BRIEF_END_CHARS && kept.startsWith(request.slice(0, BRIEF_END_CHARS)) && kept.endsWith(request.slice(-BRIEF_END_CHARS));
}

/**
 * Records the person's messages in a thread and returns what the summary carries of them. Harness notes are not the person's.
 * The first message is the brief: it is kept in full in the file, from the first compaction on, with the repository's rules
 * taken off its front and the attached evidence left out. Later compactions hold the brief already, so the clipped copy the
 * seed carries is not recorded again as a message of its own.
 */
export async function carryPersonMessages(root: string, sessionId: string, messages: ChatMessage[], constitution?: string): Promise<{ summary: string[]; file: string }> {
  const prefix = constitution?.trim() ? constitutionPrefix(constitution) : undefined;
  const logged = await readPersonMessages(sessionId);
  const said: string[] = [];
  // Whether the first message of the thread, the brief, is among `said`. Without the constitution's prefix it cannot be read.
  let briefInSaid = false;
  let first = true;
  for (const message of messages) {
    if (message.role !== 'user' || message.harness || typeof message.content !== 'string' || !message.content.trim()) continue;
    // The repository's instructions come back as a user message in the thread; they are the constitution's, not the person's.
    let text: string | undefined = message.content;
    if (prefix && text.startsWith(prefix)) text = text.slice(prefix.length);
    else if (text.startsWith(CONSTITUTION_HEADER)) text = undefined;
    if (text !== undefined) {
      if (first) briefInSaid = true;
      said.push(withoutNewestNote(text));
    }
    first = false;
  }
  // A text is already in the file when the file holds it, or a copy of it that the seed clipped (same opening and ending). Only the
  // thread's first message can be the brief; it is recorded in full, with the attached evidence left out, unless it is there already.
  const isLogged = (text: string) => logged.some((line) => sameBrief(line, text));
  const opening = briefInSaid ? said[0]! : undefined;
  const later = briefInSaid ? said.slice(1) : said;
  const fresh = opening === undefined || isLogged(opening) ? later : [requestPartOf(opening), ...later];
  await recordPersonMessages(sessionId, fresh);
  // The summary does not repeat the brief: the seed carries it, and the file the seed names holds it whole, even when it is the only message.
  const now = await readPersonMessages(sessionId);
  const brief = briefInSaid ? now.find((line) => sameBrief(line, said[0]!)) : undefined;
  // Only a brief the seed has to cut needs the file: a shorter one stays whole in the thread, and the project gets no extra folder.
  if (brief !== undefined && brief.length > REQUEST_CHARS) await copyIntoProject(root, sessionId);
  return summaryPersonMessages(root, sessionId, SUMMARY_PERSON_CHARS, brief);
}
