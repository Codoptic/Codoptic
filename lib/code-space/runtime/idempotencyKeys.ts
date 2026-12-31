// Idempotency keys for run submissions (audit tool-loop: double submit on POST /agent). A client that retries a
// submission sends the same Idempotency-Key; the second one is refused while the first is still remembered. Keys are
// kept in this process only, for two days: a retry after a restart is not caught (stated in the audit log).

// Two days: a phone that was offline for a day still retries with the same key. The cap below bounds the memory.
export const IDEMPOTENCY_TTL_MS = 2 * 24 * 3_600_000;
export const IDEMPOTENCY_CAP = 1000;
const KEY_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

export function parseIdempotencyKey(value: string | null): { ok: true; key: string | null } | { ok: false } {
  if (value === null || value === '') return { ok: true, key: null };
  return KEY_PATTERN.test(value) ? { ok: true, key: value } : { ok: false };
}

export class RecentKeys {
  private readonly seenAt = new Map<string, number>();

  constructor(
    private readonly ttlMs = IDEMPOTENCY_TTL_MS,
    private readonly cap = IDEMPOTENCY_CAP,
    private readonly now: () => number = Date.now,
  ) {}

  /** Records the key and returns true when it was already recorded and has not expired. */
  checkAndRecord(key: string): boolean {
    const at = this.now();
    this.prune(at);
    const previous = this.seenAt.get(key);
    if (previous !== undefined && at - previous < this.ttlMs) return true;
    this.seenAt.delete(key);
    this.seenAt.set(key, at);
    while (this.seenAt.size > this.cap) {
      const oldest = this.seenAt.keys().next().value;
      if (oldest === undefined) break;
      this.seenAt.delete(oldest);
    }
    return false;
  }

  size(): number {
    return this.seenAt.size;
  }

  private prune(at: number): void {
    for (const [key, when] of this.seenAt) {
      if (at - when >= this.ttlMs) this.seenAt.delete(key);
      else break;
    }
  }
}

/** The answer to refuse a repeated submission with, or null when this one may go ahead. No key: not checked. */
export function refuseRepeatedSubmission(req: Request): Response | null {
  const idempotency = parseIdempotencyKey(req.headers.get('idempotency-key'));
  if (!idempotency.ok) return Response.json({ error: 'Idempotency-Key must be 8 to 128 letters, digits, hyphens or underscores.' }, { status: 400 });
  if (idempotency.key && runSubmissionKeys.checkAndRecord(idempotency.key)) {
    return Response.json({ error: 'This run was already submitted.', reason: 'duplicate_submission' }, { status: 409 });
  }
  return null;
}

/** The process-wide store used by the routes that start work. */
export const runSubmissionKeys = new RecentKeys();
