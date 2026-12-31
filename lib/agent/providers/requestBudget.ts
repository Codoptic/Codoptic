/**
 * The requests one model call may send in all: every key tried, every provider retry and every fallback leg inside it.
 * Without a shared count a 503 on three keys sent 27 requests per call, and the loop's retries multiplied that again
 * (162 in one user turn). One object is made per model call and passed down, so each layer spends from the same count.
 */
export const MODEL_CALL_REQUESTS = 12;

/**
 * Thrown when the call has no requests left. `cause` is the last real failure of the call, so the caller classifies the
 * outage that used the requests (a 503, a 429), not the budget. Never retried by the retry layer, and never a reason to
 * bench a key.
 */
export class BudgetSpentError extends Error {
  readonly budgetSpent = true;
  override readonly cause?: unknown;
  constructor(cause?: unknown) {
    super(`The model call used up its ${MODEL_CALL_REQUESTS} requests.`);
    this.name = 'BudgetSpentError';
    this.cause = cause;
  }
}

export function isBudgetSpent(err: unknown): boolean {
  return (err as { budgetSpent?: boolean } | undefined)?.budgetSpent === true;
}

/** The real failure behind a budget error, or the error itself when it has none. */
export function unwrapBudget(err: unknown): unknown {
  return isBudgetSpent(err) && (err as BudgetSpentError).cause !== undefined ? (err as BudgetSpentError).cause : err;
}

interface Pot {
  left: number;
  last?: unknown;
  attempts: number;
  /** Loop tries begun in this step (the first try is 1). */
  tries: number;
  /** True for the count the agent loop makes per step: the loop owns the waiting between tries (see codeAgentLoop). */
  loopOwned: boolean;
}

/**
 * A count of requests shared by every view made from it. keepingBack(n) is a view that may not spend the last n, so a
 * primary leg cannot use up the count a fallback or a later rung still needs. The last real failure is kept on the count,
 * so whichever layer runs out reports what went wrong.
 */
/**
 * A failure that another key can really help with: a rate limit, a key refused as invalid or not entitled, or a model one
 * key cannot call. A server fault (5xx, a refused or dropped connection, a timeout) is the same for every key, so a loop-owned
 * step tries one key for it and leaves the next try to the loop.
 */
export function failureNeedsAnotherKey(err: unknown): boolean {
  const e = err as { status?: number; code?: string } | undefined;
  if (e?.code === 'model_not_entitled') return true;
  return e?.status === 401 || e?.status === 403 || e?.status === 404 || e?.status === 429;
}

export class RetryBudget {
  private readonly pot: Pot;
  private readonly keep: number;

  constructor(total: number, keep = 0, pot?: Pot) {
    this.pot = pot ?? { left: Math.max(0, Math.floor(total)), attempts: 0, tries: 0, loopOwned: false };
    this.keep = Math.max(0, keep);
  }

  /** The count for one model step of the agent loop. The loop makes one per step and makes a fresh one after a shrink. */
  static forStep(): RetryBudget {
    const budget = new RetryBudget(MODEL_CALL_REQUESTS);
    budget.pot.loopOwned = true;
    return budget;
  }

  /** True for the count a loop step owns: a provider does not back off inside it, the loop does. */
  isLoopOwned(): boolean {
    return this.pot.loopOwned;
  }

  /** Called when the loop starts a try of its step. */
  beginTry(): void {
    this.pot.tries += 1;
  }

  /** Tries the loop has begun in this step. */
  tryCount(): number {
    return this.pot.tries;
  }

  /** Spends one request. Returns false when none is left above what is kept back. */
  take(): boolean {
    if (this.pot.left <= this.keep) return false;
    this.pot.left -= 1;
    return true;
  }

  /** Called as each attempt starts: the stream attempt, then each retry. */
  beginAttempt(): void {
    this.pot.attempts += 1;
  }

  /**
   * Keys one attempt may try. The first attempt tries every key at once (a 429 on one key still reaches the others). Each
   * retry after it tries one key, so the retries keep their spacing rather than being used up in a few rounds over the keys.
   */
  keysForAttempt(keys: number): number {
    return this.pot.attempts <= 1 ? Math.max(1, keys) : 1;
  }

  /** Records the real failure of a request that was sent. Budget errors are not recorded: they are not a failure of the model. */
  noteFailure(err: unknown): void {
    if (!isBudgetSpent(err)) this.pot.last = err;
  }

  /** The error for a call that has no requests left, carrying the last real failure. */
  spent(): BudgetSpentError {
    return new BudgetSpentError(this.pot.last);
  }

  /** The same count, with `n` requests held back for later legs. */
  keepingBack(n: number): RetryBudget {
    return new RetryBudget(0, this.keep + Math.max(0, Math.floor(n)), this.pot);
  }

  remaining(): number {
    return Math.max(0, this.pot.left - this.keep);
  }
}
