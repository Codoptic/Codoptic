import type { ContextLedgerRecord } from '@/lib/code-space/domain/types';
import type { RunIndexRecord } from '../runIndex';
import { redactSecretText } from '@/lib/security/secrets';

/**
 * Search over the earlier runs of one project: each run's request, and the decisions, checks and repairs its context
 * ledger recorded. Read-only, no model call. Matching is plain: each word of the query must appear, most words first.
 */

export const MAX_QUERY_CHARS = 200;
export const MAX_TERMS = 8;
export const MAX_HITS = 10;
const EXCERPT_CHARS = 280;
/** A document matches when this share of the query's words appear in it (at least one). */
const MIN_SHARE = 0.6;
const LEDGER_KINDS = new Set(['decision', 'validation', 'repair']);

export interface HistoryHit {
  runId: string;
  sessionId: string;
  createdAt: number;
  source: 'request' | 'decision' | 'validation' | 'repair';
  excerpt: string;
  score: number;
}

export interface HistoryData {
  runs: Array<Pick<RunIndexRecord, 'runId' | 'sessionId' | 'projectRoot' | 'title' | 'request' | 'startedAt'>>;
  contextLedgerEntries: ContextLedgerRecord[];
}

export function queryTerms(query: string): string[] {
  const terms = query.toLowerCase().slice(0, MAX_QUERY_CHARS).split(/\s+/).filter(Boolean);
  return Array.from(new Set(terms)).slice(0, MAX_TERMS);
}

export function searchProjectHistory(
  data: HistoryData,
  input: { projectRoot: string; excludeRunId?: string; query: string; limit?: number },
): HistoryHit[] {
  const terms = queryTerms(input.query);
  if (!terms.length) return [];
  const limit = Math.min(MAX_HITS, Math.max(1, Math.floor(input.limit ?? 8)));
  const runs = new Map(data.runs.filter((run) => run.projectRoot === input.projectRoot && run.runId !== input.excludeRunId).map((run) => [run.runId, run]));

  const documents: Array<{ run: HistoryData['runs'][number]; source: HistoryHit['source']; text: string }> = [];
  // Secrets are removed before matching, so an excerpt cut at its edge cannot leave half a key behind.
  for (const run of runs.values()) documents.push({ run, source: 'request', text: redactSecretText(run.request ?? run.title) });
  for (const entry of data.contextLedgerEntries) {
    const run = runs.get(entry.runId);
    if (!run || !LEDGER_KINDS.has(entry.kind)) continue;
    documents.push({ run, source: entry.kind as HistoryHit['source'], text: redactSecretText([entry.summary, entry.path, entry.command].filter(Boolean).join(' · ')) });
  }

  const needed = Math.max(1, Math.ceil(terms.length * MIN_SHARE));
  const hits: HistoryHit[] = [];
  for (const doc of documents) {
    const lower = doc.text.toLowerCase();
    const found = terms.filter((term) => lower.includes(term));
    if (found.length < needed) continue;
    hits.push({
      runId: doc.run.runId,
      sessionId: doc.run.sessionId,
      createdAt: doc.run.startedAt,
      source: doc.source,
      excerpt: excerptAround(doc.text, lower, found[0] ?? terms[0] ?? ''),
      score: found.length,
    });
  }
  return hits
    .sort((a, b) => b.score - a.score || b.createdAt - a.createdAt)
    .slice(0, limit);
}

/** A window of the text around the first match, with whitespace collapsed. The text is already redacted by the caller. */
export function excerptAround(text: string, lower: string, term: string): string {
  const at = Math.max(0, lower.indexOf(term));
  const start = Math.max(0, at - Math.floor(EXCERPT_CHARS / 3));
  const window = text.slice(start, start + EXCERPT_CHARS).replace(/\s+/g, ' ').trim();
  const prefix = start > 0 ? '…' : '';
  const suffix = start + EXCERPT_CHARS < text.length ? '…' : '';
  return `${prefix}${window}${suffix}`;
}
