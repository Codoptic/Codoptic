/**
 * A counting limit with direct hand-over: a released slot goes to the first waiter at once, so a caller arriving in between
 * cannot take it and push the count over the limit.
 */
export class Slots {
  private used = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(private readonly limit: number) {}

  /** Takes a slot now if one is free; never queues. */
  tryTake(): boolean {
    if (this.used < this.limit) {
      this.used++;
      return true;
    }
    return false;
  }

  /** Takes a slot, waiting in line if none is free. */
  take(): Promise<void> {
    if (this.tryTake()) return Promise.resolve();
    return new Promise<void>((resolve) => this.waiting.push(resolve));
  }

  /** Gives a slot back. If someone is waiting, the slot passes to them and the count does not change. */
  give(): void {
    const next = this.waiting.shift();
    if (next) next();
    else this.used--;
  }

  inUse(): number {
    return this.used;
  }
}
