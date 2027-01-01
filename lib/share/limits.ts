/**
 * Sliding-window counters for shared links. Kept apart from the phone's own limits so a flood of link traffic cannot use up the
 * owner's allowance. Pure: the clock is passed in, so tests need no pauses.
 */
export const SHARE_CONNECTIONS_MAX = 60;
export const SHARE_REQUESTS_PER_MINUTE = 1200;
const WINDOW_MS = 60_000;

export class Window {
  private readonly hits = new Map<string, number[]>();

  /** Counts one hit for `who` and says whether it is within `most` per minute. A refused hit is not counted. */
  take(who: string, most: number, now = Date.now()): boolean {
    const recent = (this.hits.get(who) ?? []).filter((at) => now - at < WINDOW_MS);
    if (recent.length >= most) {
      this.hits.set(who, recent);
      return false;
    }
    recent.push(now);
    this.hits.set(who, recent);
    return true;
  }

  /** How many addresses or links are being counted. */
  size(): number {
    return this.hits.size;
  }

  /** Forgets the counts that have left the window, so the map does not grow without end. */
  prune(now = Date.now()): void {
    for (const [who, list] of this.hits) {
      const recent = list.filter((at) => now - at < WINDOW_MS);
      if (recent.length) this.hits.set(who, recent);
      else this.hits.delete(who);
    }
  }
}

/** Open shared-link requests, across all visitors. A request over the limit is refused at once. */
export class Slots {
  private open = 0;
  constructor(private readonly most: number) {}
  enter(): boolean {
    if (this.open >= this.most) return false;
    this.open += 1;
    return true;
  }
  leave(): void {
    this.open = Math.max(0, this.open - 1);
  }
  get count(): number {
    return this.open;
  }
}

/** The share places that count as crowded: from this many open, a newcomer makes room by cutting the least-taking reader. */
export const SHARE_CROWDED_AT = Math.ceil(SHARE_CONNECTIONS_MAX * 0.8);
/** The window in which a reader's bytes count when the least-taking reader is chosen. */
export const TAKING_WINDOW_MS = 2_000;

/**
 * The copies being read now, with the bytes each sent in the last TAKING_WINDOW_MS. Whatever the address, the reader that has
 * taken least goes first when the share places are crowded, so a stalled crowd cannot hold every place.
 */
export class Readers<T> {
  private readonly rows = new Map<T, { sent: Array<{ at: number; bytes: number }>; order: number }>();
  private seq = 0;

  add(reader: T): void {
    this.rows.set(reader, { sent: [], order: (this.seq += 1) });
  }

  remove(reader: T): void {
    this.rows.delete(reader);
  }

  sent(reader: T, bytes: number, now = Date.now()): void {
    const row = this.rows.get(reader);
    if (row) row.sent.push({ at: now, bytes });
  }

  /** The reader that has taken least in the window; ties go to the one that started first. */
  least(now = Date.now()): T | undefined {
    let best: { reader: T; total: number; order: number } | undefined;
    for (const [reader, row] of this.rows) {
      row.sent = row.sent.filter((entry) => now - entry.at < TAKING_WINDOW_MS);
      const total = row.sent.reduce((sum, entry) => sum + entry.bytes, 0);
      if (!best || total < best.total || (total === best.total && row.order < best.order)) best = { reader, total, order: row.order };
    }
    return best?.reader;
  }

  get size(): number {
    return this.rows.size;
  }
}

/**
 * Bytes of copy a link has actually sent in the last minute, kept in one-second buckets. Charged as the copy is read from disk
 * (the pipe reads only as fast as the visitor takes it), so a request closed at once costs little. One address may use at most
 * `perAddress` of the minute's bytes, so a single visitor cannot spend the whole link's budget.
 */
export class ByteBudget {
  private readonly buckets = new Map<number, { bytes: number; by: Map<string, number> }>();

  constructor(private readonly most: number, private readonly perAddress: number) {}

  /** Bytes still allowed for this address in the last minute (never more than the link has left). */
  left(address: string, now = Date.now()): number {
    this.prune(now);
    let total = 0;
    let mine = 0;
    for (const bucket of this.buckets.values()) {
      total += bucket.bytes;
      mine += bucket.by.get(address) ?? 0;
    }
    return Math.max(0, Math.min(this.most - total, this.perAddress - mine));
  }

  /** Counts bytes that were sent for this address. */
  charge(address: string, bytes: number, now = Date.now()): void {
    const second = Math.floor(now / 1000);
    const bucket = this.buckets.get(second) ?? { bytes: 0, by: new Map<string, number>() };
    bucket.bytes += bytes;
    bucket.by.set(address, (bucket.by.get(address) ?? 0) + bytes);
    this.buckets.set(second, bucket);
    this.prune(now);
  }

  private prune(now: number): void {
    const oldest = Math.floor(now / 1000) - 59;
    for (const second of this.buckets.keys()) if (second < oldest) this.buckets.delete(second);
  }
}
