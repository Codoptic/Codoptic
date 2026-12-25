/**
 * One health check's outcome. `found` says what was seen, in a sentence. `fix` says what to do, in one plain
 * sentence, and is null when nothing needs doing. Neither may contain a key, a password, a token or an address.
 */
export type HealthStatus = 'ok' | 'warning' | 'failed';

export interface HealthResult {
  /** Stable id, for keys in a list and for tests. */
  id: string;
  name: string;
  status: HealthStatus;
  found: string;
  fix: string | null;
}

export interface HealthReport {
  checkedAt: string;
  /** The worst status of any check. */
  overall: HealthStatus;
  results: HealthResult[];
}

const RANK: Record<HealthStatus, number> = { ok: 0, warning: 1, failed: 2 };

export function worstStatus(results: readonly HealthResult[]): HealthStatus {
  return results.reduce<HealthStatus>((worst, result) => (RANK[result.status] > RANK[worst] ? result.status : worst), 'ok');
}

export function buildReport(results: HealthResult[], now: Date = new Date()): HealthReport {
  return { checkedAt: now.toISOString(), overall: worstStatus(results), results };
}

/** Removes anything that looks like a web address, so an endpoint or a mail server never reaches the page or the terminal. */
export function withoutAddresses(text: string): string {
  return text.replace(/\b(?:https?|smtps?|imaps?):\/\/\S+/gi, '[address]').replace(/\b[\w.-]+@[\w.-]+\.\w+\b/g, '[address]');
}
