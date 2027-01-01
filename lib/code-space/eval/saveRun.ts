import { redactSecretText } from '../../security/secrets';
import { getEventStore } from '../runtime/eventStore';
import { readRunRecord } from '../runtime/runIndex';

/**
 * Turns one finished run into a draft example: its request is the input, and its full final answer is the expected result,
 * for the person to check and correct. The run record keeps only the start of the answer, so the full answer is read from the
 * run's event log. Nothing is saved here: see caseStore.ts.
 */
// Run ids are `run:<time>:<random>` (see runId.ts). A slash or a dot is refused: an id never names a path.
const RUN_ID = /^[A-Za-z0-9_:-]{4,120}$/;

export interface RunSource {
  readRun(runId: string): Promise<{ request?: string } | null>;
  readFinalAnswer(runId: string): Promise<string | null>;
}

export const eventRunSource: RunSource = {
  readRun: async (runId) => readRunRecord(runId, () => false),
  readFinalAnswer: async (runId) => {
    const events = await getEventStore().list(runId);
    let last: string | null = null;
    for (const event of events) {
      const content = (event.payload as { content?: unknown } | undefined)?.content;
      if (event.type === 'message.assistant.completed' && typeof content === 'string' && content.trim()) last = content.trim();
    }
    return last;
  },
};

export interface DraftFromRun {
  input: string;
  expected: string;
  answer: string;
  runId: string;
  expectedFromRun: true;
}

export async function draftFromRun(runId: string, source: RunSource = eventRunSource): Promise<{ ok: true; draft: DraftFromRun } | { ok: false; reason: string }> {
  if (!RUN_ID.test(runId)) return { ok: false, reason: 'There is no such run.' };
  const record = await source.readRun(runId);
  if (!record) return { ok: false, reason: 'There is no run with that id to save.' };
  const answer = await source.readFinalAnswer(runId);
  if (!answer) return { ok: false, reason: 'This run has no finished answer yet, so there is nothing to save.' };
  const input = record.request?.trim() ?? '';
  if (!input) return { ok: false, reason: 'This run kept no request to save as the input.' };
  const cleaned = redactSecretText(answer);
  return { ok: true, draft: { input, expected: cleaned, answer: cleaned, runId, expectedFromRun: true } };
}
