import { journalTable } from '@/lib/code-space/runtime/loopJournal/journal';
import { loadJournal } from '@/lib/code-space/runtime/loopJournal/store';
import { monitorsOf } from '@/lib/code-space/runtime/wakes/monitors';
import { redactSecretText } from '@/lib/security/secrets';

export const runtime = 'nodejs';

/** The rounds of a conversation's long work, as a short table, and the monitors watching in it. Text is redacted again on the way out. */
export async function GET(req: Request) {
  const session = new URL(req.url).searchParams.get('session') ?? '';
  if (!session || session.length > 200) return Response.json({ error: 'Say which conversation.' }, { status: 400 });
  const journal = await loadJournal(session);
  const rows = journalTable(journal, 20).map((row) => ({ ...row, result: redactSecretText(row.result), evidence: redactSecretText(row.evidence), decision: redactSecretText(row.decision) }));
  const monitors = (await monitorsOf(session)).map((monitor) => ({ id: monitor.id, kind: monitor.kind, reason: redactSecretText(monitor.reason) }));
  return Response.json({ rows, monitors, rounds: journal.rounds.length });
}
