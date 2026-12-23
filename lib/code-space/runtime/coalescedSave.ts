/** Runs one save at a time. Requests that arrive during a save are answered by one more save after it, with the latest state. */
export class CoalescedSave {
  private running: Promise<void> | undefined;
  private again = false;

  constructor(private readonly save: () => Promise<void>) {}

  request(): void {
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = (async () => {
      do {
        this.again = false;
        await this.save();
      } while (this.again);
    })()
      .catch(() => undefined)
      .finally(() => { this.running = undefined; });
  }

  /** Waits for the save in progress, if any. */
  async settled(): Promise<void> {
    await this.running;
  }
}
