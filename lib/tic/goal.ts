/**
 * "Keep working until ...": Tic runs its own turns towards the person's quoted finish line. The state is saved before and after
 * each turn, so a restart resumes from the last finished one and says what may have been cut off. The goal judge
 * (goalJudge.ts, shared with code) checks progress. A rate limit is waited out without spending a turn. When only the person
 * can decide, the goal waits with its question until the person answers in the chat. A private conversation is checked on the
 * local model only.
 */
import { isOutage, type GoalVerdict } from '@/lib/code-space/runtime/goalJudge';
import type { ProviderSession } from '@/lib/agent/providers';
import { providerFailureKind } from '@/lib/agent/providers/retry';
import { shared } from './shared';
import { explainFailure } from './plainWords';
import { routeQuestion, type DecidedQuestion } from './goalQuestions';
import { countOf } from './goalCount';

export type GoalEnd = 'met' | 'stopped' | 'out_of_time' | 'asked' | 'failed';

/** A goal without a limit of its own gets these; they are reported when reached and extended with one word. */
export const DEFAULT_GOAL_TURNS = 200;
export const DEFAULT_GOAL_HOURS = 12;

export interface GoalState {
  /** The person's finish line, quoted word for word from what they wrote. */
  condition: string;
  /** Turns Tic has finished, not counting waits. */
  turns: number;
  startedAt: number;
  /** The turn budget and time budget, set from the person's own limit or the defaults. */
  turnBudget?: number;
  timeBudgetMs?: number;
  checklist?: string[];
  lastSummary?: string;
  lastReason?: string;
  /** What code found wrong in the files at the last look. Kept beside the last reason, which an answer or a decision replaces. */
  filesSay?: string;
  /** How many checks in a row gave the same reason. */
  repeats?: number;
  /** Set after three checks gave the same reason: the approach is changed, and the next repeat asks. */
  changedApproach?: boolean;
  /** What each turn tried since the approach was last looked at, newest last. */
  tried?: string[];
  /** Set while a turn is running: what it was for. A restart that finds it set knows that turn may have been cut off. */
  inTurn?: string;
  /** Set while waiting out a rate limit, so the page can say when Tic tries again. */
  waitingUntil?: number;
  /** The one question only the person can answer. The goal waits with it until the answer comes. */
  question?: string;
  /** The action card the goal waits on: its id and what it will do. The goal goes on by itself once the card is settled. */
  card?: { id: string; preview: string };
  /** Questions already answered, by the person or by Tic inside the finish line. Kept so a repeat is not asked again. */
  decided?: DecidedQuestion[];
  /** What the last met check looked at, as one sentence (from the facts), shown when the goal is met. */
  checkedWords?: string;
  /** How many of the things asked for are in the folder, as the last turn left them. */
  counts?: { done: number; total: number; noun: string };
  /** Set while the goal waits for the model on this Mac to start: it retries by itself, and needs no answer from the person. */
  modelWait?: boolean;
  ended?: GoalEnd;
  failure?: string;
}

export interface TurnResult {
  text: string;
  /** What the tools returned this turn, quoted. Empty means nothing was shown. */
  evidence: string;
  /** Set when the turn ended with a question only the person can answer. */
  ask?: string;
  /** An action from this turn that waits for the person's yes. */
  card?: { id: string; preview: string };
  /** The reply was written on the local model because the conversation is private. */
  private?: boolean;
  /** How many of the things asked for are in the folder after this turn. */
  counts?: { done: number; total: number; noun: string };
}

export type CardEnd = 'done' | 'failed' | 'declined' | 'lapsed' | 'unknown';

const CARD_WORDS: Record<CardEnd, string> = {
  done: 'The person said yes, and it was done. The result is in the conversation.',
  failed: 'The person said yes, but it failed. The reason is in the conversation.',
  declined: 'The person said no. Do not do it, and do not ask for it again.',
  unknown: 'The person said yes, but Codoptic stopped before it finished. Check what happened before doing it again.',
  lapsed: 'Nobody answered in time, so it was not done.',
};

export interface GoalDeps {
  now(): number;
  sleep(ms: number, signal: AbortSignal): Promise<void>;
  turn(prompt: string, signal: AbortSignal): Promise<TurnResult | null>;
  judge(input: { condition: string; summary: string; evidence: string; checklist?: string[]; private?: boolean }, signal: AbortSignal): Promise<GoalVerdict | null>;
  /** The facts the files give for the finish line, worked out by code (goalFacts.ts). A failed fact is never met. */
  facts?(signal: AbortSignal): Promise<{ ok: boolean; problems: string[]; quotes: string[]; checked?: string[] }>;
  /** The person's next message in the chat, or null when the goal is stopped first. */
  waitForAnswer(signal: AbortSignal): Promise<string | null>;
  /** How the person's yes was settled: done, failed, declined or lapsed. Null when the goal is stopped first. */
  waitForCard?(id: string, signal: AbortSignal, restarted: boolean): Promise<CardEnd | null>;
  waiting?(question: string): void | Promise<void>;
  /** A question Tic decided for itself, or took from the files, as one line for the progress message. */
  decided?(line: string): void | Promise<void>;
  resumed?(): void | Promise<void>;
  save(state: GoalState): Promise<void>;
  /** The defaults, used when the goal has no budget of its own. */
  maxTurns: number;
  maxMs: number;
}

const BACKOFF_START_MS = 30_000;
const BACKOFF_MAX_MS = 15 * 60_000;
const NOT_SHOWN = 'Nothing has been shown yet that proves it.';
const SAME_REASON_LIMIT = 3;

function reasonOf(error: unknown): string {
  return explainFailure(error, 'Tic could not finish.').slice(0, 200);
}

/** The model on this Mac is needed for private words and is not running. The goal waits for it; it does not fail. */
export function isNoLocalModel(error: unknown): boolean {
  return (error as { name?: string } | null)?.name === 'NoLocalModel';
}

const MODEL_RETRY_MS = 60_000;
const MODEL_QUESTION = 'This now needs the model on this Mac. Start it, and I will carry on.';

/** What Tic is asked each turn: the finish line quoted, what a restart cut off, the last check, and how to stop to ask. */
export function goalPrompt(state: GoalState): string {
  return [
    `Keep working until: “${state.condition}”.`,
    state.inTurn ? `A turn may have been cut off by a restart while it was: ${state.inTurn}. Check what already happened before doing it again. Do not repeat any send, purchase, deletion or change whose result you do not know: check first, or ask.` : '',
    state.lastReason && state.lastReason !== state.filesSay ? `The last check said: ${state.lastReason}` : '',
    state.lastReason === NOT_SHOWN ? 'Your words alone do not count: open the file or look up the result with a tool in this turn.' : '',
    state.filesSay ? `Codoptic read your files and worked out: ${state.filesSay} Fix each of these first, by writing those files again with what is said here. Do not read everything back or add it all up again before that. If one of them is not part of the finish line, say so and leave it.` : '',
    state.changedApproach ? 'The last three checks gave the same reason. Change your approach: try something different, and say what you tried. Leave work that is already right as it is.' : '',
    ...(state.decided?.length ? [`Already decided, do not ask again: ${state.decided.slice(-10).map((item) => `${item.question} ${item.answer}`).join(' ')}`] : []),
    'Work only towards that. Show what you checked: quote the result that proves it. If only the person can decide something, end with one line starting “DECISION:” and the question, and stop.',
  ].filter(Boolean).join('\n');
}

/** The question from a turn's "DECISION:" line, or undefined when the turn does not stop to ask. */
export function parseDecision(text: string): string | undefined {
  const line = /^DECISION:\s*(.+)$/mu.exec(text);
  return line?.[1]?.trim().slice(0, 500) || undefined;
}

/** A goal state read back after a restart. Its last turn is still in `inTurn`, so the model is told it may have been cut off. */
export function resumeGoalState(saved: GoalState): GoalState {
  return { ...saved, ended: undefined, failure: undefined };
}

/**
 * Runs the goal until it is met, runs out of time or turns, is stopped, fails, or waits for the person's answer. Every turn and
 * check is saved, so a restart has what was done. Met needs the check to pass AND something shown this turn.
 */
/** A free model goes missing for minutes at a time and comes back, so a goal waits for it, and asks again at least this often. */
const MISSING_MAX_MS = 5 * 60_000;
const isMissing = (error: unknown) => providerFailureKind(error) === 'model_missing';

export async function runGoal(start: GoalState, deps: GoalDeps, signal: AbortSignal): Promise<GoalState> {
  const state: GoalState = { ...start, ended: undefined };
  const turnBudget = () => state.turnBudget ?? deps.maxTurns;
  const timeBudget = () => state.timeBudgetMs ?? deps.maxMs;
  let waits = 0;
  const end = async (ended: GoalEnd, failure?: string): Promise<GoalState> => {
    state.ended = ended;
    if (failure) state.failure = failure;
    state.waitingUntil = undefined;
    state.inTurn = undefined;
    await deps.save({ ...state });
    return state;
  };
  const waitOut = async (error: unknown): Promise<void> => {
    const ms = Math.min(BACKOFF_START_MS * 2 ** waits, isMissing(error) ? MISSING_MAX_MS : BACKOFF_MAX_MS);
    waits += 1;
    state.waitingUntil = deps.now() + ms;
    await deps.save({ ...state });
    await deps.sleep(ms, signal);
    state.waitingUntil = undefined;
  };
  /** Waits for the model on this Mac, retrying by itself. Nothing is asked of the person and no turn is spent. */
  const modelWait = async (): Promise<void> => {
    state.modelWait = true;
    state.question = MODEL_QUESTION;
    await deps.save({ ...state });
    await deps.waiting?.(MODEL_QUESTION);
    await deps.sleep(MODEL_RETRY_MS, signal);
  };
  /** Called once a turn or check has worked again: the goal is running, not waiting. */
  const modelBack = async (): Promise<void> => {
    if (!state.modelWait) return;
    state.modelWait = undefined;
    state.question = undefined;
    await deps.save({ ...state });
    await deps.resumed?.();
  };
  /** Waits with the question until the person answers. False when the goal was stopped while it waited. */
  const askAndWait = async (question: string): Promise<boolean> => {
    state.question = question;
    await deps.save({ ...state });
    await deps.waiting?.(question);
    const answer = await deps.waitForAnswer(signal);
    if (signal.aborted || answer === null) return false;
    state.question = undefined;
    state.decided = [...(state.decided ?? []), { question: question.slice(0, 300), answer: answer.slice(0, 500) }].slice(-30);
    state.lastReason = `The person answered: “${answer.slice(0, 500)}”.`;
    state.repeats = 0;
    await deps.resumed?.();
    return true;
  };

  /**
   * Waits until the card is settled, or the person writes instead. Without this a goal took "a yes is needed" for a finished
   * turn, asked itself the same thing and went round. False when the goal was stopped while it waited.
   */
  const waitOnCard = async (card: { id: string; preview: string }, restarted = false): Promise<boolean> => {
    if (!deps.waitForCard) return true;
    state.card = card;
    await deps.save({ ...state });
    await deps.waiting?.(`say yes or no to: ${card.preview.split('\n')[0]!.slice(0, 200)}`);
    const either = new AbortController();
    const linked = AbortSignal.any([signal, either.signal]);
    const settled = await Promise.race([
      deps.waitForCard(card.id, linked, restarted).then((end) => (end ? CARD_WORDS[end] : null)),
      deps.waitForAnswer(linked).then((words) => (words === null ? null : `The person wrote: “${words.slice(0, 500)}”.`)),
    ]);
    either.abort();
    if (signal.aborted || settled === null) return false;
    state.card = undefined;
    state.lastReason = settled;
    state.repeats = 0;
    await deps.save({ ...state });
    await deps.resumed?.();
    return true;
  };
  /** What the model that checks makes of the work when the facts keep saying no. Null when it cannot be asked now. */
  const secondOpinion = async (result: TurnResult, quotes: string[]): Promise<GoalVerdict | null> => {
    const evidence = [result.evidence, ...quotes].filter(Boolean).join('\n');
    return deps.judge({ condition: state.condition, summary: result.text, evidence, checklist: state.checklist, private: result.private }, signal).catch(() => null);
  };

  // A goal that was waiting for an answer when Tic stopped still waits for it first.
  if (state.modelWait) {
    // The model wait is retried by itself: a restart does not ask the person anything for it.
    state.modelWait = undefined;
    state.question = undefined;
  } else if (state.question) {
    if (!(await askAndWait(state.question))) return end('stopped');
  } else if (state.card) {
    if (!(await waitOnCard(state.card, true))) return end('stopped');
  }
  for (;;) {
    if (signal.aborted) return end('stopped');
    if (deps.now() - state.startedAt >= timeBudget()) return end('out_of_time');
    if (state.turns >= turnBudget()) return end('out_of_time');

    const prompt = goalPrompt(state);
    state.inTurn = `turn ${state.turns + 1}, working towards the finish line`;
    await deps.save({ ...state });
    let result: TurnResult | null;
    try {
      result = await deps.turn(prompt, signal);
    } catch (error) {
      if (signal.aborted) return end('stopped');
      // A rate limit or outage waits and tries again. The turn still counts as in progress, so the retry is told what may have been cut off.
      if (isOutage(error) || isMissing(error)) { await waitOut(error); continue; }
      if (isNoLocalModel(error)) { await modelWait(); continue; }
      return end('failed', reasonOf(error));
    }
    if (signal.aborted) return end('stopped');
    if (!result) return end('failed', 'Tic did not finish the turn.');
    state.inTurn = undefined;
    waits = 0;
    await modelBack();
    state.turns += 1;
    state.lastSummary = result.text;
    if (result.card) {
      if (!(await waitOnCard(result.card))) return end('stopped');
      continue;
    }
    if (result.ask) {
      // Code routes the question first: one already decided or answered by the files goes on without the person.
      const facts = deps.facts ? await deps.facts(signal) : undefined;
      if (facts) state.filesSay = facts.ok ? undefined : facts.problems.join(' ');
      const route = routeQuestion(result.ask, { decided: state.decided ?? [], facts });
      if (route.kind === 'person') {
        if (!(await askAndWait(result.ask))) return end('stopped');
      } else {
        const answer = route.kind === 'decided' ? route.answer : 'Tic decides for itself, inside the finish line.';
        state.decided = [...(state.decided ?? []), { question: result.ask.slice(0, 300), answer: answer.slice(0, 500) }].slice(-30);
        state.lastReason = `Decided (${route.why}): ${answer}`;
        state.repeats = 0;
        await deps.decided?.(`Decided ${route.kind === 'decided' ? 'from what is already known' : 'for itself'}: ${result.ask.slice(0, 120)}`);
      }
      await deps.save({ ...state });
      continue;
    }

    // The facts the files give come first: a claim they contradict is not met, and the model is not asked about it.
    const fact = deps.facts ? await deps.facts(signal) : null;
    state.filesSay = fact && !fact.ok ? fact.problems.join(' ') : undefined;
    let verdict: GoalVerdict | null = null;
    if (fact && !fact.ok) {
      verdict = { met: false, reason: fact.problems.join(' ') };
    } else {
      // A rate limit on the check waits and asks again; the turn just taken is not spent twice.
      for (;;) {
        try {
          const evidence = fact ? [result.evidence, ...fact.quotes].filter(Boolean).join('\n') : result.evidence;
          verdict = await deps.judge({ condition: state.condition, summary: result.text, evidence, checklist: state.checklist, private: result.private }, signal);
          break;
        } catch (error) {
          if (signal.aborted) return end('stopped');
          if (isOutage(error) || isMissing(error)) { await waitOut(error); continue; }
          if (isNoLocalModel(error)) { await modelWait(); continue; }
          return end('failed', reasonOf(error));
        }
      }
    }
    await modelBack();
    if (verdict?.checklist) state.checklist = verdict.checklist;
    // The files code has just read count as shown. Without this a finished goal was sent back eleven times on 31 Dec 2026, because Tic
    // had no reason to open again what it had already opened, and only what a tool returned in the same turn was counted.
    const shown = Boolean(result.evidence.trim() || (fact?.ok && fact.checked?.length && fact.quotes.length));
    // The reason kept is the one compared, so a goal that is told the same thing again and again is noticed.
    const reason = verdict?.met && !shown ? NOT_SHOWN : verdict?.reason ?? 'The check could not decide yet.';
    // Amounts move from turn to turn while the complaint stays the same, so the figures do not make it a new reason.
    const gist = (words?: string) => words?.replace(/[\d.,]+/gu, '#');
    state.repeats = gist(state.lastReason) === gist(reason) ? (state.repeats ?? 0) + 1 : 0;
    state.lastReason = reason;
    state.tried = [...(state.tried ?? []), result.text.slice(0, 120)].slice(-20);
    if (result.counts) state.counts = result.counts;
    if (verdict?.met && fact?.ok && fact.checked?.length) state.checkedWords = checkedSentence(fact.checked);
    if (verdict?.met && shown) return end('met');

    if ((state.repeats ?? 0) >= SAME_REASON_LIMIT) {
      // Code reads the finish line by pattern and can misread it. When the model that checks says the work is done, the person
      // settles it: telling Tic to try something else would spoil finished work.
      const second = fact && !fact.ok ? await secondOpinion(result, fact.quotes) : null;
      if (second?.met) {
        if (!(await askAndWait(`The work looks finished, but my check of the files says: ${reason} Is it done? Say yes to finish, or tell me what to fix.`))) return end('stopped');
        if (/^\s*(yes|yep|yeah|done|finished|it is|correct)\b/iu.test(state.decided?.at(-1)?.answer ?? '')) return end('met');
        state.changedApproach = false;
      } else if (!state.changedApproach) {
        // The same reason three times: try a different approach before anything else.
        state.changedApproach = true;
        state.repeats = 0;
      } else {
        // Still the same after the changed approach: stop and ask, with what was tried.
        const tried = [...new Set(state.tried.slice(-SAME_REASON_LIMIT).map(firstWords))].map((words) => `“${words}”`).join(', ');
        if (!(await askAndWait(`My check still says: ${reason} I have tried this: ${tried}. What should I do?`))) return end('stopped');
        state.changedApproach = false;
        state.repeats = 0;
      }
    }
    await deps.save({ ...state });
  }
}

/** The start of what a turn said, on one line and without Markdown marks, cut between words. */
function firstWords(text: string): string {
  const line = text.replace(/[`*#]/gu, '').replace(/\s+/gu, ' ').trim();
  return line.length <= 70 ? line.replace(/[.:;,]+$/u, '') : `${line.slice(0, 70).replace(/\s+\S*$/u, '')}…`;
}

/** The person's limit from "... for 2 hours" or "... for 15 turns", or nothing when they gave none. */
export function goalLimitOf(text: string): { hours?: number; turns?: number } {
  const match = /\bfor (\d+(?:\.\d+)?) (hours?|hrs?|minutes?|mins?|turns?)\s*$/iu.exec(text);
  if (!match) return {};
  const amount = Number(match[1]);
  if (!(amount > 0)) return {};
  const unit = match[2]!.toLowerCase();
  if (unit.startsWith('turn')) return { turns: Math.floor(amount) };
  if (unit.startsWith('min')) return { hours: amount / 60 };
  return { hours: amount };
}

/** A goal's budgets from the person's own limit, or the long defaults. */
export function goalBudgetsOf(text: string): { turnBudget: number; timeBudgetMs: number } {
  const limit = goalLimitOf(text);
  return {
    turnBudget: limit.turns ?? DEFAULT_GOAL_TURNS,
    timeBudgetMs: (limit.hours ?? DEFAULT_GOAL_HOURS) * 60 * 60_000,
  };
}

/** Carries on after the limit was reached: the budgets grow by the defaults, and the goal is not ended. */
export function extendGoal(state: GoalState, defaultTurns = DEFAULT_GOAL_TURNS): GoalState {
  return {
    ...state,
    ended: undefined,
    turnBudget: (state.turnBudget ?? defaultTurns) + defaultTurns,
    timeBudgetMs: (state.timeBudgetMs ?? DEFAULT_GOAL_HOURS * 3_600_000) + DEFAULT_GOAL_HOURS * 3_600_000,
  };
}

/** The line a chat is told when a goal ends or waits. */
export function goalOutcomeWords(state: GoalState): string {
  if (state.ended === 'met') return state.checkedWords ? `Met. ${state.checkedWords}` : `Met: ${state.lastSummary ?? 'the goal is met.'}`;
  if (state.ended === 'stopped' && state.counts) return `Stopped. ${state.counts.done} files were written.`;
  if (state.ended === 'stopped') return 'Stopped by you.';
  if (state.ended === 'out_of_time') return `Stopped at its limit after ${state.turns} turns. ${state.lastReason ?? ''} Say “extend” to carry on for another ${DEFAULT_GOAL_TURNS} turns.`.replace(/\s+/g, ' ');
  if (state.ended === 'asked' && state.question) return `Needs you: ${state.question} Reply here and the same goal carries on.`;
  return `Could not finish: ${state.failure ?? 'Tic could not finish.'}`;
}

const NUMBER_WORDS = new Set('one two three four five six seven eight nine ten eleven twelve twenty thirty forty fifty hundred thousand many some several few'.split(' '));

const NAME_SKIP = new Set(('a an the and or of in on for to with that which each its it back read grow grows you your yours have has had been be is are was were '
  + 'make making made makes called named file folder numbered different every all do does write written writes lists lines line one its then so as at by from into '
  + 'please keep working until say says').split(' '));

/** A short name for a goal from the words of its finish line: the first three words that carry the subject, with the first capital. */
/** What was checked, in one plain sentence: "Checked 120 ledgers, 12 monthly rows and the grand total. All match." */
export function checkedSentence(items: readonly string[]): string {
  const list = items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
  return `Checked ${list}. All match.`;
}

export function goalName(condition: string): string {
  // A count in the finish line names the goal: "120 ledgers and a report" says what is wanted.
  const counted = countOf(condition);
  const report = /\b(report|summary)\b/iu.test(condition);
  // Only a goal that names a folder or a report is named this way; a file goal keeps its subject words.
  if (counted && (report || /[\w.-]+\/[\w.-]+/u.test(condition))) {
    return `${counted.total} ${counted.noun}${report ? ' and a report' : ''}`;
  }
  const all = condition.replace(/^keep working until\s+/iu, '').split(/[\s,;:()"“”]+/u).map((word) => word.replace(/[.?!]+$/u, ''))
    .filter((word) => word && !NAME_SKIP.has(word.toLowerCase()) && !NUMBER_WORDS.has(word.toLowerCase()) && !/^\d+$/u.test(word));
  // A file name is the subject only when the sentence has no other words for it.
  const subject = all.filter((word) => !/[./\\]/u.test(word));
  const picked = (subject.length ? subject : all).slice(0, 3).join(' ');
  return picked ? picked[0]!.toUpperCase() + picked.slice(1) : 'Goal';
}

/** As long as the coding agent's own goals. A shorter limit cut the end off a goal without a word, so its last demand was never checked. */
const CONDITION_MAX = 40_000;

/** The finish line from "Keep working until ...", over as many lines as it takes, or null when the words do not say one. */
export function goalFromWords(text: string): string | null {
  const match = /^\s*keep working until\s+([\s\S]+?)\s*$/iu.exec(text);
  const condition = match?.[1]?.trim();
  return condition && condition.length >= 3 ? condition.slice(0, CONDITION_MAX) : null;
}

const answerWaiters = shared('goal.answerWaiters', () => new Map<string, (text: string | null) => void>());

/** Waits for the person's next chat message while a goal needs an answer. Resolves null when the signal stops it. */
export function waitForGoalAnswer(ticId: string, signal: AbortSignal): Promise<string | null> {
  return new Promise((resolve) => {
    const done = (text: string | null) => { if (answerWaiters.get(ticId) === done) answerWaiters.delete(ticId); resolve(text); };
    answerWaiters.set(ticId, done);
    signal.addEventListener('abort', () => done(null), { once: true });
  });
}

/** Hands the person's chat message to the goal waiting for it. False when no goal is waiting in this chat. */
export function answerGoal(ticId: string, text: string): boolean {
  const done = answerWaiters.get(ticId);
  if (!done) return false;
  done(text);
  return true;
}

/**
 * The model that checks the goal. A private conversation uses the local model only; with none ready the goal does not start,
 * and the cloud model is never asked about private words.
 */
export async function goalSession(input: {
  private: boolean;
  local: () => Promise<ProviderSession | null>;
  cloud: () => Promise<ProviderSession>;
}): Promise<{ session: ProviderSession } | { refused: string }> {
  if (!input.private) return { session: await input.cloud() };
  const local = await input.local();
  if (!local) return { refused: 'No local model is ready, so this goal cannot run on private words. Set one up, or ask without the private parts.' };
  return { session: local };
}

/** The number of the turn a goal runs next: a resumed goal goes on from its saved count, not from turn 1. */
export function nextTurnNumber(resume: GoalState | undefined): number {
  return (resume?.turns ?? 0) + 1;
}
