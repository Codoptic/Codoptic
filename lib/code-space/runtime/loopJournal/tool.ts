import type { ToolCall } from '@/lib/agent/providers';
import type { CodeAgentContext, ToolExecutionResult } from '../tools/context';
import { str } from '../tools/shared';
import { commandsSince } from './evidence';
import { decideRound, journalTable, nextAnswer, recordEntry, type Journal } from './journal';
import { changeJournal, loadJournal } from './store';
import { clearRefusals, isWithdrawn, noteRefusal, withdraw } from './withdrawal';

/** The person asked for passing tests, in words like "make the tests pass" or "fix the failing checks". */
const ASKS_FOR_PASS = /\b(tests?|checks?|suite|specs?)\b[^.\n]*\b(pass|passing|green)\b|\b(pass|passing|green)\b[^.\n]*\b(tests?|checks?|suite)\b|\bfix\b[^.\n]*\b(failing|broken)\b/i;

const refuse = (content: string): ToolExecutionResult => ({ content, isError: true, recoverable: true });

const numberOf = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);

/** The stages as a list. Some models send the list as text. */
function listOf(value: unknown): unknown[] | undefined {
  let list = value;
  if (typeof value === 'string') {
    try {
      list = JSON.parse(value);
    } catch {
      return undefined;
    }
  }
  return Array.isArray(list) && list.length ? list : undefined;
}

/**
 * Several stages in one call, in order, each held to the rules of a call of its own. The first one refused ends it, with those before it
 * kept, and so does Revalidate: what it decides has to be read before a new round begins.
 */
async function recordSeveral(call: ToolCall, stages: unknown[], ctx: CodeAgentContext): Promise<ToolExecutionResult> {
  const said: string[] = [];
  for (const [index, item] of stages.entries()) {
    const one = item && typeof item === 'object' ? (item as Record<string, unknown>) : {};
    const result = await loopJournalTool({ ...call, input: { ...one, stages: undefined, do: 'record' } }, ctx);
    if (result.isError) return { ...result, content: [...said, result.content].join('\n') };
    const more = index < stages.length - 1;
    // What to do next is said once, after the last one.
    said.push(more && str(one.stage) !== 'Revalidate' ? (result.content.split(' Evidence attached')[0] ?? result.content) : result.content);
    if (more && str(one.stage) === 'Revalidate') {
      said.push('The stages sent after Revalidate were not recorded: read what it decided first.');
      break;
    }
  }
  return { content: said.join('\n') };
}

/**
 * `loop_journal`: the stage record of long work. The order and the evidence rules are enforced here, not in the model's
 * wording: a stage out of turn, an empty summary, or a result with no command behind it is refused.
 */
export async function loopJournalTool(call: ToolCall, ctx: CodeAgentContext): Promise<ToolExecutionResult> {
  const input = call.input;
  // A helper's journal is its own. Without one, the parent's session journal would be written, so the call is refused.
  if (ctx.isSubagent && !ctx.journalId) return refuse('This helper has no journal of its own, so loop_journal is not available to it. Finish the step and say what was done.');
  const sessionId = ctx.journalId ?? ctx.sessionId;
  if (!sessionId) return refuse('This run has no conversation to keep a journal in.');
  if (ctx.isSubagent && isWithdrawn(sessionId)) return refuse('loop_journal is taken away from this helper, after the same refusal came twice. Finish the step with attempt_completion and say what was done and what was not.');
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
  if (action === 'record' && input.stages !== undefined && !str(input.stage)) {
    const stages = listOf(input.stages);
    return stages ? recordSeveral(call, stages, ctx) : refuse('stages must be a list, in order: [{"stage": "Investigate", "summary": "…"}, {"stage": "Design", "summary": "…"}]. For one stage, send stage and summary instead.');
  }
  if (action === 'record') {
    const outcome = await changeJournal(sessionId, async (journal: Journal) => {
      const result = recordEntry(
        journal,
        { stage: str(input.stage), summary: str(input.summary), findings: numberOf(input.findings), acceptance: str(input.acceptance), open: numberOf(input.open), signature: str(input.signature) },
        (since) => commandsSince(sessionId, since),
        ctx.runId,
        now,
        // No failure from before the work is known to this journal yet (the mission's own baseline is private to it), so a failure is old only when the pass names it.
        { asksForPass: ASKS_FOR_PASS.test(ctx.userRequest ?? ''), failingBefore: [] },
      );
      if (!result.ok) return result;
      // Revalidate is decided at once, by the same rules as "decide": a model that never asked went on into round after round.
      const decided = result.value.entry.stage === 'Revalidate' ? decideRound(result.value.journal, now) : null;
      journal.rounds = (decided?.ok ? decided.value.journal : result.value.journal).rounds;
      journal.updatedAt = now;
      return result;
    });
    if (!outcome.ok) {
      const count = noteRefusal(sessionId, outcome.reason);
      if (ctx.isSubagent && count >= 2) {
        withdraw(sessionId);
        return refuse(`${outcome.reason} The same refusal came twice, so loop_journal is taken away from this helper. Finish the step with attempt_completion and say what was done and what was not.`);
      }
      return refuse(outcome.reason);
    }
    clearRefusals(sessionId);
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
