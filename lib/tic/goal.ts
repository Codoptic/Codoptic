/**
 * "Keep working until ...": Tic runs its own turns towards the person's quoted finish line. The state is saved after each turn,
 * the goal judge (goalJudge.ts, shared with code) checks progress, a rate limit is waited out without spending a turn, and Tic
 * stops to ask when only the person can decide. A private conversation is checked on the local model only.
 */
import { isOutage, type GoalVerdict } from '@/lib/code-space/runtime/goalJudge';
import type { ProviderSession } from '@/lib/agent/providers';

export type GoalEnd = 'met' | 'stopped' | 'out_of_time' | 'asked' | 'failed';

export interface GoalState {
  /** The person's finish line, quoted word for word from what they wrote. */
  condition: string;
  /** Turns Tic has taken, not counting waits. */
  turns: number;
  startedAt: number;
  checklist?: string[];
  lastSummary?: string;
  lastReason?: string;
  /** Set while waiting out a rate limit, so the page can say when Tic tries again. */
  waitingUntil?: number;
  /** The one question only the person can answer, when the goal stopped to ask. */
  question?: string;
  ended?: GoalEnd;
  failure?: string;
}

export interface TurnResult {
  text: string;
  /** What the tools returned this turn, quoted. Empty means nothing was shown. */
  evidence: string;
  /** Set when the turn ended with a question only the person can answer. */
  ask?: string;
}

export interface GoalDeps {
  now(): number;
  sleep(ms: number, signal: AbortSignal): Promise<void>;
  turn(prompt: string, signal: AbortSignal): Promise<TurnResult | null>;
  judge(input: { condition: string; summary: string; evidence: string; checklist?: string[] }, signal: AbortSignal): Promise<GoalVerdict | null>;
  save(state: GoalState): Promise<void>;
  maxTurns: number;
  maxMs: number;
}

const BACKOFF_START_MS = 30_000;
const BACKOFF_MAX_MS = 15 * 60_000;
const NOT_SHOWN = 'Nothing has been shown yet that proves it.';

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message.slice(0, 200) : 'Tic could not finish.';
}

/** What Tic is asked each turn: the finish line quoted, the last check's reason, and how to stop to ask. */
export function goalPrompt(state: GoalState): string {
  return [
    `Keep working until: “${state.condition}”.`,
    state.lastReason ? `The last check said: ${state.lastReason}` : '',
    'Work only towards that. Show what you checked: quote the result that proves it. If only the person can decide something, end with one line starting “DECISION:” and the question, and stop.',
  ].filter(Boolean).join('\n');
}

/** The question from a turn's "DECISION:" line, or undefined when the turn does not stop to ask. */
export function parseDecision(text: string): string | undefined {
  const line = /^DECISION:\s*(.+)$/mu.exec(text);
  return line?.[1]?.trim().slice(0, 500) || undefined;
}

/**
 * Runs the goal until it is met, asks, runs out of time or turns, is stopped, or fails. Every turn and check is saved, so a
 * restart has what was done. Met needs the check to pass AND something shown this turn: a bare "done" is not enough.
 */
export async function runGoal(start: GoalState, deps: GoalDeps, signal: AbortSignal): Promise<GoalState> {
  const state: GoalState = { ...start, ended: undefined };
  let waits = 0;
  const end = async (ended: GoalEnd, failure?: string): Promise<GoalState> => {
    state.ended = ended;
    if (failure) state.failure = failure;
    state.waitingUntil = undefined;
    await deps.save({ ...state });
    return state;
  };
  const waitOut = async (): Promise<void> => {
    const ms = Math.min(BACKOFF_START_MS * 2 ** waits, BACKOFF_MAX_MS);
    waits += 1;
    state.waitingUntil = deps.now() + ms;
    await deps.save({ ...state });
    await deps.sleep(ms, signal);
    state.waitingUntil = undefined;
  };
  for (;;) {
    if (signal.aborted) return end('stopped');
    if (deps.now() - state.startedAt >= deps.maxMs) return end('out_of_time');
    if (state.turns >= deps.maxTurns) return end('out_of_time');

    let result: TurnResult | null;
    try {
      result = await deps.turn(goalPrompt(state), signal);
    } catch (error) {
      if (signal.aborted) return end('stopped');
      if (isOutage(error)) { await waitOut(); continue; }
      return end('failed', reasonOf(error));
    }
    if (signal.aborted) return end('stopped');
    if (!result) return end('failed', 'Tic did not finish the turn.');
    waits = 0;
    state.turns += 1;
    state.lastSummary = result.text;
    if (result.ask) {
      state.question = result.ask;
      return end('asked');
    }

    // A rate limit on the check waits and asks again; the turn just taken is not spent twice.
    let verdict: GoalVerdict | null = null;
    for (;;) {
      try {
        verdict = await deps.judge({ condition: state.condition, summary: result.text, evidence: result.evidence, checklist: state.checklist }, signal);
        break;
      } catch (error) {
        if (signal.aborted) return end('stopped');
        if (isOutage(error)) { await waitOut(); continue; }
        return end('failed', reasonOf(error));
      }
    }
    if (verdict?.checklist) state.checklist = verdict.checklist;
    state.lastReason = verdict?.reason ?? 'The check could not decide yet.';
    if (verdict?.met && result.evidence.trim()) return end('met');
    if (verdict?.met) state.lastReason = NOT_SHOWN;
    await deps.save({ ...state });
  }
}

/** The finish line from "Keep working until ...", or null when the words do not say one. */
export function goalFromWords(text: string): string | null {
  const match = /^\s*keep working until\s+(.+?)\s*$/iu.exec(text);
  const condition = match?.[1]?.trim();
  return condition && condition.length >= 3 ? condition.slice(0, 500) : null;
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
