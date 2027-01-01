/** The id the app gives each run: `run:<time>:<random>`. Saved examples accept ids of this shape (see saveRun.ts). */
export function newRunId(now: number = Date.now(), random: () => string = () => Math.random().toString(36).slice(2, 8)): string {
  return `run:${now}:${random()}`;
}
