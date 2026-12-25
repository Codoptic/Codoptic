/**
 * Runs the bench queue: a bounded number of workers, one more try for each provider outage up to a limit, and an early
 * stop when the provider looks down. The attempt runner is passed in, so the policy is tested with fake outages.
 *
 * An outage is never a fail: it is returned with its outage kind, and the summary counts it apart.
 */
import type { TaskResult } from './runTask';
import { providerDown } from './summary';

export interface QueueItem {
  task: { id: string };
  attempt: number;
}

export interface QueuePolicy {
  /** Tries after the first for one attempt that ends on an outage. */
  outageRetries: number;
  /** Wait before the first retry; doubles each time. */
  outageWaitMs: number;
  /** Consecutive outage attempts that mean the provider is down. Zero turns the stop off. */
  outageStop: number;
  sleep?: (ms: number) => Promise<void>;
}

export interface QueueOutcome {
  results: TaskResult[];
  stoppedEarly?: string;
  /** Items never started because the run stopped early. */
  notRun: number;
}

export async function runQueue<T extends QueueItem>(
  items: T[],
  concurrency: number,
  runOnce: (item: T, retry: number) => Promise<TaskResult>,
  policy: QueuePolicy,
): Promise<QueueOutcome> {
  const queue: T[] = [...items];
  const results: TaskResult[] = [];
  let consecutiveOutages = 0;
  let stoppedEarly: string | undefined;
  const sleep = policy.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  async function attemptWithRetries(item: T): Promise<void> {
    for (let retry = 0; ; retry += 1) {
      const res = await runOnce(item, retry);
      res.retry = retry;
      results.push(res);
      if (!res.outage) {
        consecutiveOutages = 0;
        return;
      }
      consecutiveOutages += 1;
      if (providerDown(consecutiveOutages, policy.outageStop)) {
        const kinds = [...new Set(results.filter((result) => result.outage).map((result) => result.outage))].join(', ');
        stoppedEarly = `the provider looked down: ${consecutiveOutages} attempts in a row ended on an outage (${kinds}). Stopped early; the rest were not run.`;
        return;
      }
      if (retry >= policy.outageRetries) return;
      await sleep(policy.outageWaitMs * 2 ** retry);
    }
  }

  async function worker(): Promise<void> {
    // Checked before each item is taken, so an item is not removed from the queue after the stop.
    while (!stoppedEarly) {
      const item = queue.shift();
      if (!item) return;
      await attemptWithRetries(item);
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker));
  return { results, stoppedEarly, notRun: queue.length };
}
