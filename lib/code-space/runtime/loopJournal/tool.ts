import type { ToolCall } from '@/lib/agent/providers';
import type { CodeAgentContext, ToolExecutionResult } from '../tools/context';
import { str } from '../tools/shared';
import { commandsSince } from './evidence';
import { decideRound, journalTable, nextAnswer, recordEntry, type Journal } from './journal';
import { changeJournal, loadJournal } from './store';

const refuse = (content: string): ToolExecutionResult => ({ content, isError: true, recoverable: true });

const numberOf = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);

/**
 * `loop_journal`: the stage record of long work. The order and the evidence rules are enforced here, not in the model's
 * wording: a stage out of turn, an empty summary, or a result with no command behind it is refused.
 */
export async function loopJournalTool(call: ToolCall, ctx: CodeAgentContext): Promise<ToolExecutionResult> {
  const input = call.input;
  const sessionId = ctx.journalId ?? ctx.sessionId;
  if (!sessionId) return refuse('This run has no conversation to keep a journal in.');
  // A stage and a summary sent with "next" are a record under the wrong word. Answering only with the stage due dropped
  // them silently, and a model went round the same ten stages without saving one.
  const action = str(input.do) === 'next' && str(input.stage) && str(input.summary) ? 'record' : str(input.do);
  const now = Date.now();
  if (action === 'next') {
    const answer = nextAnswer(await loadJournal(sessionId, now), now);
    return { content: answer.text };
  }
  if (action === 'show') {
    const rows = journalTable(await loadJournal(sessionId, now));
    if (!rows.length) return { content: 'The journal is empty. Start round 1 with Investigate.' };
    const lines = ['| Round | Stage | Result | Evidence |', '| --- | --- | --- | --- |', ...rows.map((row) => `| ${row.round} | ${row.stage} | ${row.result} | ${row.evidence || '-'} |`)];
    return { content: lines.join('\n') };
  }
  if (action === 'record') {
    const outcome = await changeJournal(sessionId, async (journal: Journal) => {
      const result = recordEntry(
        journal,
        { stage: str(input.stage), summary: str(input.summary), findings: numberOf(input.findings), acceptance: str(input.acceptance), open: numberOf(input.open), signature: str(input.signature) },
        (since) => commandsSince(sessionId, since),
        ctx.runId,
        now,
      );
      if (!result.ok) return result;
      // Revalidate is decided at once, by the same rules as "decide": a model that never asked went on into round after round.
      const decided = result.value.entry.stage === 'Revalidate' ? decideRound(result.value.journal, now) : null;
      journal.rounds = (decided?.ok ? decided.value.journal : result.value.journal).rounds;
      journal.updatedAt = now;
      return result;
    });
    if (!outcome.ok) return refuse(outcome.reason);
    const { entry, round } = outcome.value;
    const shown = entry.evidence.length ? entry.evidence.map((item) => `${item.command} exited ${item.exitCode ?? 'with no status'}`).join('; ') : 'none needed';
    const journal = await loadJournal(sessionId, now);
    const recorded = `Recorded ${entry.stage} in round ${round}. Evidence attached from the run: ${shown}.`;
    const before = journal.rounds.find((item) => item.n === round - 1);
    const reminder = entry.stage === 'Investigate' && before?.decision === 'complete' ? ` Round ${before.n} already passed: go on only if there is new work, otherwise call attempt_completion.` : '';
    const done = entry.stage === 'Revalidate' ? journal.rounds.find((item) => item.n === round) : undefined;
    if (done?.decision && done.decision !== 'complete') return { content: `${recorded} ${done.decisionNote}` };
    return { content: `${recorded}${reminder} ${nextAnswer(journal, now).text}` };
  }
  if (action === 'decide') {
    const outcome = await changeJournal(sessionId, async (journal: Journal) => {
      const result = decideRound(journal, now);
      if (!result.ok) return result;
      journal.rounds = result.value.journal.rounds;
      journal.updatedAt = now;
      return result;
    });
    if (!outcome.ok) return refuse(outcome.reason);
    const { decision, note } = outcome.value;
    if (decision === 'complete') return { content: `Complete. ${note}` };
    return { content: `${note} Continue the loop.` };
  }
  return refuse('Say what to do: do "next", "record" (with stage), "decide" or "show".');
}
