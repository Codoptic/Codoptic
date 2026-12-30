import type { ToolImage } from '@/lib/agent/providers/types';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import type { CodeSpaceClarifyingQuestion } from '@/lib/code-space/core';
import { formatClarificationAnswers, WAKE_HEADING } from '@/lib/code-space/clarificationAnswers';
import { buildPlanImplementationPrompt } from '@/lib/code-space/planBuild';
import { readPlanVersions } from './planVersions';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { writeFileAtomic } from './atomicWrite';
import { withFileLock } from './fileLock';
import { trackRun, untrackRun } from './runClients';
import { clampAutonomy } from './autonomyCeiling';
import { AgentRuntimeRequestSchema, type AgentRuntimeRequest, type RunAgent } from './run/schemas';

/**
 * How a conversation goes on when the page is not there to continue it: the last request of each session, without its key
 * or pictures, and any questions its run ended on. An answer or a follow-up sent from a phone or by email starts the next
 * run from it. It belongs to one run: once a newer run starts in the session, an answer to the older one finds nothing.
 */
export interface Continuation {
  version: 1;
  runId: string;
  request: Omit<AgentRuntimeRequest, 'apiKey'>;
  /** A key came with the request. It is never saved, so only the page can go on when the server has none of its own. */
  hadKey: boolean;
  questions: CodeSpaceClarifyingQuestion[];
  /** The plan the run wrote. Building it is one of the ways to go on. */
  planPath?: string;
  /** Answers so far: questions are put one at a time, away from the page. */
  answers: Record<string, string[]>;
  savedAt: number;
}

const QuestionSchema = z.object({
  id: z.string(),
  header: z.string().optional(),
  question: z.string(),
  choices: z.array(z.string()),
  allowMultiple: z.boolean().optional(),
  rationale: z.string().optional(),
  options: z.array(z.object({ label: z.string(), description: z.string().optional(), recommended: z.boolean().optional() })).optional(),
});
const ContinuationSchema = z.object({
  version: z.literal(1),
  runId: z.string(),
  request: AgentRuntimeRequestSchema.omit({ apiKey: true }),
  hadKey: z.boolean(),
  questions: z.array(QuestionSchema),
  planPath: z.string().optional(),
  answers: z.record(z.string(), z.array(z.string())),
  savedAt: z.number(),
});

const KEPT_MS = 100 * 24 * 60 * 60_000;
const folder = () => path.join(process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic', 'projects'), '_continue');
const fileFor = (sessionId: string) => path.join(folder(), `${createHash('sha256').update(sessionId).digest('hex').slice(0, 32)}.json`);

/** A saved conversation is a few megabytes at most. A bigger file is not read (F-15). */
const MAX_CONTINUATION_BYTES = 8 * 1024 * 1024;

async function readFile(file: string): Promise<Continuation | null> {
  try {
    if ((await fs.stat(file)).size > MAX_CONTINUATION_BYTES) return null;
    const parsed = ContinuationSchema.safeParse(JSON.parse(await fs.readFile(file, 'utf8')));
    return parsed.success ? (parsed.data as Continuation) : null;
  } catch {
    return null;
  }
}

/** Saved when a run ends or asks something. It replaces whatever an earlier run of the session left. */
export async function saveContinuation(runId: string, request: AgentRuntimeRequest, questions: CodeSpaceClarifyingQuestion[] = [], planPath?: string): Promise<void> {
  const { apiKey, images: _images, planRevision: _revision, goal: _goal, ...kept } = request;
  const record: Continuation = { version: 1, runId, request: kept, hadKey: Boolean(apiKey), questions, planPath, answers: {}, savedAt: Date.now() };
  await fs.mkdir(folder(), { recursive: true, mode: 0o700 });
  await withFileLock(fileFor(request.sessionId), () => writeFileAtomic(fileFor(request.sessionId), JSON.stringify(record), 0o600));
  await dropOld();
}

async function dropOld(): Promise<void> {
  for (const name of await fs.readdir(folder()).catch(() => [] as string[])) {
    if (!name.endsWith('.json')) continue;
    const file = path.join(folder(), name);
    const stat = await fs.stat(file).catch(() => null);
    if (stat && Date.now() - stat.mtimeMs > KEPT_MS) await fs.rm(file, { force: true }).catch(() => undefined);
  }
}

/** A new run in the session: nothing older can be answered any more. */
export async function clearContinuation(sessionId: string): Promise<void> {
  await fs.rm(fileFor(sessionId), { force: true }).catch(() => undefined);
}

/** What a run left to continue from, or null when a newer run has started since. */
export async function readContinuation(sessionId: string, runId: string): Promise<Continuation | null> {
  const record = await readFile(fileFor(sessionId));
  return record?.runId === runId ? record : null;
}

/** The newest run of the session that can be gone on from, or null when one is working now or nothing was kept. */
export async function latestContinuation(sessionId: string): Promise<string | null> {
  return (await readFile(fileFor(sessionId)))?.runId ?? null;
}

/** The messages before the person's message `ordinal` (1-based). */
function messagesBefore(messages: AgentRuntimeRequest['messages'], ordinal: number): AgentRuntimeRequest['messages'] {
  let seen = 0;
  const at = messages.findIndex((message) => message.role === 'user' && ++seen === ordinal);
  return at < 0 ? messages : messages.slice(0, at);
}

/** The conversation went back to before the person's message `ordinal`. It goes on from there, as the run `runId` left it. */
export async function cutContinuation(sessionId: string, ordinal: number, runId?: string): Promise<void> {
  const file = fileFor(sessionId);
  await withFileLock(file, async () => {
    const record = await readFile(file);
    if (!record) return;
    const cut: Continuation = { ...record, runId: runId ?? record.runId, request: { ...record.request, messages: messagesBefore(record.request.messages, ordinal) }, questions: [], answers: {}, planPath: undefined };
    await writeFileAtomic(file, JSON.stringify(cut), 0o600);
  });
}

/** A new conversation goes on from what `source` was after the person's message `ordinal` was answered. False when nothing is kept of it. */
export async function branchContinuation(source: string, target: string, ordinal: number, runId: string): Promise<boolean> {
  const record = await readFile(fileFor(source));
  if (!record) return false;
  const branch: Continuation = { ...record, runId, request: { ...record.request, sessionId: target, messages: messagesBefore(record.request.messages, ordinal + 1) }, questions: [], answers: {}, planPath: undefined, savedAt: Date.now() };
  await withFileLock(fileFor(target), () => writeFileAtomic(fileFor(target), JSON.stringify(branch), 0o600));
  return true;
}

/** The first question without an answer, with its place among them. */
export function nextQuestion(record: Continuation): { question: CodeSpaceClarifyingQuestion; number: number; of: number } | null {
  const index = record.questions.findIndex((question) => !record.answers[question.id]);
  return index < 0 ? null : { question: record.questions[index]!, number: index + 1, of: record.questions.length };
}

/** Keeps one answer. Null when the question is no longer waiting. */
export async function answerQuestion(sessionId: string, runId: string, questionId: string, answer: string[]): Promise<Continuation | null> {
  const file = fileFor(sessionId);
  return withFileLock(file, async () => {
    const record = await readFile(file);
    if (!record || record.runId !== runId || record.answers[questionId] || !record.questions.some((question) => question.id === questionId)) return null;
    record.answers[questionId] = answer;
    await writeFileAtomic(file, JSON.stringify(record), 0o600);
    return record;
  });
}

/**
 * Keeps the answers to all of a run's questions at once, in place of any given one at a time before (a person who sees them together
 * may change an earlier one). An empty answer leaves the choice to the agent. Null when the questions are no longer waiting, or one
 * of them is missing from the answers.
 */
export async function answerAllQuestions(sessionId: string, runId: string, answers: Record<string, string[]>): Promise<Continuation | null> {
  const file = fileFor(sessionId);
  return withFileLock(file, async () => {
    const record = await readFile(file);
    if (!record || record.runId !== runId || !record.questions.length || record.questions.some((question) => !answers[question.id])) return null;
    record.answers = Object.fromEntries(record.questions.map((question) => [question.id, answers[question.id]!]));
    await writeFileAtomic(file, JSON.stringify(record), 0o600);
    return record;
  });
}

export type ContinueResult = { ok: true; runId: string } | { ok: false; reason: 'gone' | 'needs_key' | 'not_started'; message: string };
export type StartRun = (request: AgentRuntimeRequest, emit: (event: AgentSSEEvent) => void) => Promise<void>;

const startRun: StartRun = async (request, emit) => {
  // Loaded late: the runtime itself saves continuations.
  const { AgentRuntime } = await import('./agentRuntime');
  await new AgentRuntime().run(request, emit);
};

/**
 * Starts the session's next run with these words, or with the saved answers when there are none. Taken once: the record is
 * removed first, and put back only when the run did not start.
 */
/** A run started away from the page: from a phone, by email, or by a server that came back. An open page reads these, so its conversation shows what was said and follows the run. */
export interface AwayRun {
  sessionId: string;
  /** The run it goes on from: a page takes it only when that is the newest run it knows. */
  fromRunId: string;
  runId: string;
  text: string;
  startedAt: number;
  /** The server started it again after a stop: nobody said anything, so the text is shown as a notice. */
  restarted?: boolean;
  /** The proposed changes of this very run were kept or dropped. Its new events come after `sequence`. */
  decision?: 'confirm' | 'cancel';
  sequence?: number;
  /** The conversation first went back to before this run's message: an open page takes the same messages out. */
  wentBackTo?: string;
}

const AwayRunSchema = z.array(z.object({ sessionId: z.string(), fromRunId: z.string(), runId: z.string(), text: z.string(), startedAt: z.number(), restarted: z.boolean().optional(), decision: z.enum(['confirm', 'cancel']).optional(), sequence: z.number().optional(), wentBackTo: z.string().optional() }));
const AWAY_KEPT = 100;
const awayFile = () => path.join(folder(), '_away.json');

export async function noteAwayRun(run: AwayRun): Promise<void> {
  // Taken once: callers do not wait for the note, and the state folder may be another one by the time it is written.
  const file = awayFile();
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await withFileLock(file, async () => writeFileAtomic(file, JSON.stringify([...(await readAwayRuns(file)), run].slice(-AWAY_KEPT)), 0o600));
}

async function readAwayRuns(file: string): Promise<AwayRun[]> {
  try {
    return AwayRunSchema.parse(JSON.parse(await fs.readFile(file, 'utf8')));
  } catch {
    return [];
  }
}

export const listAwayRuns = (): Promise<AwayRun[]> => readAwayRuns(awayFile());

export interface ContinueMore {
  /** What the person chose for this message and those after it. `agent` null: back to Codoptic's own; absent: the saved agent goes on. */
  setup?: Partial<Pick<AgentRuntimeRequest, 'mode' | 'model' | 'thinking' | 'effort' | 'providerId' | 'autonomy'>> & { agent?: RunAgent | null };
  /** The conversation was just taken back to before the run `to`; `from` was its newest run until then. */
  wentBack?: { to: string; from: string };
  /** Instructions for the agent that are not the person's words: read with the message, never shown as the person's bubble. */
  note?: string;
}

/** The message the model reads for an instruction the person did not type. */
export function noteMessageContent(note: string): string {
  return `Note for you, not the person's words: ${note}`;
}

export async function continueSession(sessionId: string, runId: string, say?: string | { build: true } | { revise: NonNullable<AgentRuntimeRequest['planRevision']> }, start: StartRun = startRun, images?: ToolImage[], woken?: { notice: string; count: number; quiet: number }, more: ContinueMore = {}): Promise<ContinueResult> {
  const file = fileFor(sessionId);
  const record = await withFileLock(file, async () => {
    const found = await readFile(file);
    if (!found || found.runId !== runId) return null;
    await fs.rm(file, { force: true });
    return found;
  });
  if (!record) return { ok: false, reason: 'gone', message: 'The conversation has moved on since that message.' };
  const putBack = () => withFileLock(file, async () => {
    if (!(await readFile(file))) await writeFileAtomic(file, JSON.stringify(record), 0o600);
  });

  const providerId = more.setup?.providerId ?? record.request.providerId;
  if (record.hadKey) {
    const { resolveProviderCredentials } = await import('./run/shared');
    const credentials = await resolveProviderCredentials(record.request.projectRoot, { providerId, apiKey: '', endpoint: record.request.endpoint }).catch(() => ({ apiKey: '' }));
    if (!credentials.apiKey && providerId !== 'local') {
      await putBack();
      return { ok: false, reason: 'needs_key', message: 'This conversation used an API key typed in the page, which is never saved. Continue it in Codoptic.' };
    }
  }

  const revise = typeof say === 'object' && 'revise' in say ? say.revise : null;
  // A revision that changed nothing writes no new file, so the newest version stands in for the run's own.
  const build = typeof say === 'object' && 'build' in say ? (record.planPath ?? (await readPlanVersions(record.request.projectRoot, sessionId)).at(-1)?.filePath ?? null) : null;
  if (typeof say === 'object' && !build && !revise) {
    await putBack();
    return { ok: false, reason: 'gone', message: 'There is no plan to build in this conversation.' };
  }
  const shown = revise ? `Revise the plan${revise.stepTitle ? ` (step: ${revise.stepTitle})` : ''}: ${revise.comments}` : build ? `Build from the approved plan at ${build}.` : typeof say === 'string' ? say : formatClarificationAnswers(record.questions, record.answers);
  const content = build ? buildPlanImplementationPrompt(build) : shown;
  // Earlier wake-ups are in the saved thread already; kept here too, a month of them would be sent again each time.
  const earlier = woken ? record.request.messages.filter((message) => !message.content.startsWith(WAKE_HEADING)) : record.request.messages;
  // The agent for this message: the one sent, or Codoptic's own when null is sent; otherwise the saved one stays.
  const { agent: askedAgent, ...setup } = more.setup ?? {};
  const { agent: savedAgent, ...kept } = record.request;
  const agent = askedAgent === undefined ? savedAgent : (askedAgent ?? undefined);
  let started: string | null = null;
  let refused: string | null = null;
  return new Promise<ContinueResult>((resolve) => {
    const emit = (event: AgentSSEEvent) => {
      if (!started && event.type === 'structured_event' && event.event.type === 'run.created' && event.event.runId) {
        started = event.event.runId;
        void noteAwayRun({ sessionId, fromRunId: more.wentBack?.from ?? runId, ...(more.wentBack ? { wentBackTo: more.wentBack.to } : {}), runId: started, text: woken?.notice ?? shown, startedAt: Date.now(), ...(woken ? { restarted: true } : {}) }).catch(() => undefined);
        trackRun(started, { projectName: record.request.projectName, headless: false });
        resolve({ ok: true, runId: started });
      } else if (!started && event.type === 'agent_error') refused = event.message;
    };
    // The operator's ceiling is checked again each time: a run saved before it was lowered does not keep the old level.
    void start({ ...kept, ...setup, ...(agent ? { agent } : {}), autonomy: clampAutonomy(setup.autonomy ?? record.request.autonomy).value, ...(build ? { mode: 'code' as const } : {}), ...(revise ? { mode: 'plan' as const, planRevision: revise } : {}), apiKey: '', wakes: woken && { count: woken.count, quiet: woken.quiet }, messages: [...earlier, { role: 'user', content }, ...(more.note ? [{ role: 'user' as const, content: noteMessageContent(more.note) }] : [])], images: images?.length ? images : undefined }, emit)
      .catch((error: unknown) => {
        refused ??= error instanceof Error ? error.message : String(error);
      })
      .finally(async () => {
        if (started) return untrackRun(started);
        await putBack().catch(() => undefined);
        resolve({ ok: false, reason: 'not_started', message: refused ?? 'The run could not be started.' });
      });
  });
}
