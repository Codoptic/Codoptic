import { listRecords, loadRecord } from '@/lib/research/store';
import type { ResearchSummary } from '@/lib/research/types';
import { loadJournal } from '@/lib/code-space/runtime/loopJournal/store';
import { redactSecretsDeep } from '@/lib/security/secrets';

/** Research reports and the loop journal, read only, as the phone shows them. Nothing here starts, changes or deletes anything. */

export type ReportItem = Pick<ResearchSummary, 'id' | 'title' | 'question' | 'status' | 'stage' | 'createdAt' | 'updatedAt' | 'sourceCount' | 'claimCount'>;
export interface ReportOpen extends ReportItem { stopped: boolean; error?: string; markdown: string; check: unknown }

/** The newest reports on this Mac, as a list. Follow-ups are listed on their own, as the desktop lists them. */
export async function reportList(): Promise<ReportItem[]> {
  const rows = await listRecords(200);
  return redactSecretsDeep(rows.map(({ id, title, question, status, stage, createdAt, updatedAt, sourceCount, claimCount }) => ({ id, title, question, status, stage, createdAt, updatedAt, sourceCount, claimCount }))) as ReportItem[];
}

/** One report in full, or null when there is none by that id. */
export async function reportOpen(id: string): Promise<ReportOpen | null> {
  const record = await loadRecord(id).catch(() => null);
  if (!record) return null;
  return redactSecretsDeep({ id: record.id, title: record.title, question: record.question, status: record.status, stage: record.stage, createdAt: record.createdAt, updatedAt: record.updatedAt, sourceCount: record.sources.length, claimCount: record.claims.length, stopped: record.stopped, error: record.error, markdown: record.markdown, check: record.check }) as ReportOpen;
}

export interface JournalRoundView { n: number; decision?: string; decisionNote?: string; entries: Array<{ stage: string; at: number; summary: string; acceptance?: 'pass' | 'fail'; open?: number; findings?: number }> }

/** The last few rounds of a conversation's loop journal, oldest first. */
export async function journalRounds(sessionId: string): Promise<JournalRoundView[]> {
  const journal = await loadJournal(sessionId);
  return redactSecretsDeep(journal.rounds.slice(-5).map((round) => ({
    n: round.n, decision: round.decision, decisionNote: round.decisionNote,
    entries: round.entries.map(({ stage, at, summary, acceptance, open, findings }) => ({ stage, at, summary, acceptance, open, findings })),
  }))) as JournalRoundView[];
}
