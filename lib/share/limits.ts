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
