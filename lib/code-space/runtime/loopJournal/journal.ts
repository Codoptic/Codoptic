import { redactSecretText } from '@/lib/security/secrets';
import { isRecognisedCheckCommand } from '../checkCommands';

/**
 * A round of long work, recorded stage by stage. The order is fixed; a stage that needs a command result takes it from the
 * conversation's own command record, never from what the model says it ran (evidence.ts). Pure: the store and the tool call it.
 */
export const STAGES = ['Investigate', 'Design', 'Implement', 'Execute', 'Test', 'Evaluate', 'Audit', 'Repair', 'Refine', 'Revalidate'] as const;
export type Stage = (typeof STAGES)[number];

/** A stage that runs a command has to show one: Codoptic attaches the command and its exit status from the run's record. */
const NEEDS_COMMAND: ReadonlySet<Stage> = new Set<Stage>(['Execute', 'Test', 'Revalidate']);
const NEEDS_FINDINGS: ReadonlySet<Stage> = new Set<Stage>(['Evaluate', 'Audit']);
/** Commands attached to one record, the latest ones. */
const EVIDENCE_KEPT = 5;
const SUMMARY_MAX = 1_500;
const SIGNATURE_MAX = 200;
/** Rounds kept on disk; the oldest go first. */
export const ROUNDS_KEPT = 300;

export interface Evidence {
  command: string;
  exitCode: number | null;
  at: number;
}

export interface Entry {
  stage: Stage;
  at: number;
  runId: string;
  summary: string;
  findings?: number;
  acceptance?: 'pass' | 'fail';
  open?: number;
  signature?: string;
  /** Failing checks a pass excused as failing before the work. Listed in the round's note. */
  excused?: string[];
  evidence: Evidence[];
}

export type Decision = 'continue' | 'complete' | 'change_approach';

export interface Round {
  n: number;
  startedAt: number;
  entries: Entry[];
  decision?: Decision;
  /** Why the decision was made, in words for the person. */
  decisionNote?: string;
}

export interface Journal {
  version: 1;
  sessionId: string;
  rounds: Round[];
  updatedAt: number;
}

export type Refusal = { ok: false; reason: string };
export type Outcome<T> = { ok: true; value: T } | Refusal;

export const emptyJournal = (sessionId: string, now: number): Journal => ({ version: 1, sessionId, rounds: [], updatedAt: now });

const hasRevalidate = (round: Round): boolean => round.entries.some((entry) => entry.stage === 'Revalidate');

/** The round the next record goes into: the last one, unless it has finished. */
export function openRound(journal: Journal, now: number): Round {
  const last = journal.rounds.at(-1);
  if (last && !hasRevalidate(last)) return last;
  return { n: (last?.n ?? 0) + 1, startedAt: now, entries: [] };
}

/** The stage due next in a round; undefined once Revalidate is recorded, when the round is over. */
export function dueStage(round: Round): Stage | undefined {
  return STAGES.find((stage) => !round.entries.some((entry) => entry.stage === stage));
}

/** A summary that names something checkable: a number, a path, a command, or a quoted identifier. "Looks good" is not one. */
export function hasEvidence(summary: string): boolean {
  const text = summary.trim();
  if (text.length < 15) return false;
  return /\d/.test(text) || /[\w-]+\.[a-z]{1,6}\b|\/[\w.-]+/i.test(text) || /`[^`]+`/.test(text);
}

export interface RecordInput {
  stage: string;
  summary?: string;
  findings?: number;
  acceptance?: string;
  open?: number;
  signature?: string;
}

export interface NextAnswer {
  round: number;
  stage: Stage;
  text: string;
}

/** One stage a reply took up to a third of a run (hard benchmark, 1 January 2027), so the first answer of a round says they may go together. */
const TOGETHER = 'Do the work first, then record every stage it covered in one call: do "record" with "stages", a list in order. There is no need to ask for "next" in between.';

/** What to do next: the stage due in the open round, and why it is that one. */
export function nextAnswer(journal: Journal, now: number): NextAnswer {
  const round = openRound(journal, now);
  const stage = dueStage(round) ?? 'Investigate';
  const last = journal.rounds.at(-1);
  // A passed round is the end. Told to start the next one, a model recorded 28 rounds of "nothing left" (30 Dec 2026).
  if (last && last.decision === 'complete' && round !== last) return { round: round.n, stage, text: `Round ${last.n} is complete, so the journal needs nothing more: call attempt_completion now. Start round ${round.n} only for new work.` };
  const text = stage === 'Investigate' && round.entries.length === 0
    ? `Round ${round.n}: start with Investigate. Record what you read and what the checks show now. ${TOGETHER}`
    : `Round ${round.n}: record ${stage} next.`;
  return { round: round.n, stage, text };
}

/** Adds one record, or says why it is refused. The journal passed in is not changed. */
/** What the run knows when a pass is judged: whether the person asked for passing tests, and which checks failed before the work began. */
export interface PassContext {
  asksForPass?: boolean;
  failingBefore?: string[];
}

/** Words that say a failure was there before the work. Only a pass that names the failing check as old can use them. */
const OLD_NAMING = /\b(before (my|the|this) (work|change|edit)s?|already (failing|failed|broken)|(were|was) failing (already|before)|failed before|pre-?existing|old failures?|not (caused|introduced) by)\b/i;

/** A run that names no file: the whole suite, such as `npm test` or `npm run test`. */
function isWholeRun(command: string): boolean {
  return !command.trim().split(/\s+/).slice(1).filter((token) => !token.startsWith('-')).some((token) => /[\\/]/.test(token) || /\.[a-z]{1,5}$/i.test(token));
}

/** Whether a summary names a failing command: the command itself, or a file it runs. */
function namesCommand(summary: string, command: string): boolean {
  const text = summary.toLowerCase();
  if (text.includes(command.toLowerCase())) return true;
  return command.split(/\s+/).some((token) => /\.[a-z]{1,5}$/i.test(token) && text.includes(token.toLowerCase()));
}

/**
 * The verdict on a pass. A failing check is settled by the same command passing later, or by a later whole-suite run that passes. One that
 * failed before the work is excused and listed, unless the person asked for passing tests. A failure that nothing shows to be old counts,
 * unless the pass names it as old. Other commands are evidence only.
 */
export function passVerdict(since: Evidence[], summary: string, context: PassContext): { counted: string[]; excused: string[] } {
  const counted: string[] = [];
  const excused: string[] = [];
  for (const [command, code] of lastRuns(since)) {
    if (!isRecognisedCheckCommand(command) || code === 0) continue;
    const lastFailure = since.map((item) => item.command).lastIndexOf(command);
    const settled = since.some((item, index) => index > lastFailure && item.exitCode === 0 && isRecognisedCheckCommand(item.command) && isWholeRun(item.command));
    if (settled) continue;
    const old = (context.failingBefore ?? []).includes(command) || (OLD_NAMING.test(summary) && namesCommand(summary, command));
    if (old && !context.asksForPass) excused.push(command);
    else counted.push(command);
  }
  return { counted, excused };
}

export function recordEntry(journal: Journal, input: RecordInput, evidenceSince: (since: number) => Evidence[], runId: string, now: number, context: PassContext = {}): Outcome<{ journal: Journal; entry: Entry; round: number }> {
  if (!(STAGES as readonly string[]).includes(input.stage)) return { ok: false, reason: `"${input.stage}" is not a stage. Use one of: ${STAGES.join(', ')}.` };
  const stage = input.stage as Stage;
  const next = structuredClone(journal);
  const round = openRound(next, now);
  if (!next.rounds.includes(round)) next.rounds.push(round);
  const due = dueStage(round);
  if (stage !== due) return { ok: false, reason: `${stage} is out of order: ${due} is next in round ${round.n}. The one call that is right now: loop_journal with do "record" and stage "${due}", with a summary of what ${due} showed.` };
  const summary = (input.summary ?? '').trim();
  if (!summary) return { ok: false, reason: `Say what ${stage} did and what it showed.` };
  // A stage that runs a command carries that command and its exit status, which say more than a number in the summary.
  if (!NEEDS_COMMAND.has(stage) && !hasEvidence(summary)) return { ok: false, reason: `The ${stage} summary names no evidence. Give a count, a file, a command or an exit status.` };
  if (NEEDS_FINDINGS.has(stage) && (!Number.isInteger(input.findings) || (input.findings as number) < 0)) return { ok: false, reason: `${stage} needs findings: the number of problems found (0 if none).` };
  if (stage === 'Revalidate') {
    if (input.acceptance !== 'pass' && input.acceptance !== 'fail') return { ok: false, reason: 'Revalidate needs acceptance: "pass" or "fail".' };
    if (!Number.isInteger(input.open) || (input.open as number) < 0) return { ok: false, reason: 'Revalidate needs open: the number of findings still open (0 if none).' };
    if (input.acceptance === 'pass' && input.open !== 0) return { ok: false, reason: 'A pass with findings still open is not a pass.' };
  }
  // Counted from the end of the round before, not from this round's first record: work is often done first and recorded after.
  const before = next.rounds[next.rounds.indexOf(round) - 1];
  const since = NEEDS_COMMAND.has(stage) ? evidenceSince(before?.entries.at(-1)?.at ?? 0) : [];
  const evidence = since.slice(-EVIDENCE_KEPT);
  if (NEEDS_COMMAND.has(stage) && evidence.length === 0) {
    return { ok: false, reason: `No command ran in this conversation${before ? ` since round ${before.n} ended` : ''}. Run the check first; its exit status is attached from the run itself.` };
  }
  if (stage === 'Revalidate' && input.acceptance === 'pass' && ![...lastRuns(evidence).values()].includes(0)) {
    return { ok: false, reason: 'A pass needs a command in this round that exited 0 when it last ran. None did.' };
  }
  // The project's own check decides a pass: a failure it shows stands against the pass unless it is settled or excused (passVerdict).
  let excused: string[] = [];
  if (stage === 'Revalidate' && input.acceptance === 'pass') {
    const verdict = passVerdict(since, summary, context);
    if (verdict.counted.length) {
      const shown = (command: string) => (command.length > 60 ? `${command.slice(0, 59)}…` : command);
      const [command] = verdict.counted;
      return { ok: false, reason: `The project's check \`${shown(command!)}\` ended with ${lastRuns(since).get(command!) ?? 'no status'} and nothing has passed since. Run it again and fix what it shows, then record the pass. If it also failed before your work, say so in the pass and name it: it is then listed as excused.` };
    }
    excused = verdict.excused;
  }
  const entry: Entry = {
    stage,
    at: now,
    runId,
    summary: redactSecretText(summary).slice(0, SUMMARY_MAX),
    ...(NEEDS_FINDINGS.has(stage) ? { findings: input.findings } : {}),
    ...(stage === 'Revalidate' ? { acceptance: input.acceptance as 'pass' | 'fail', open: input.open } : {}),
    ...(excused.length ? { excused } : {}),
    ...(input.signature?.trim() ? { signature: redactSecretText(input.signature.trim()).slice(0, SIGNATURE_MAX) } : {}),
    evidence,
  };
  round.entries.push(entry);
  next.updatedAt = now;
  if (next.rounds.length > ROUNDS_KEPT) next.rounds.splice(0, next.rounds.length - ROUNDS_KEPT);
  return { ok: true, value: { journal: next, entry, round: round.n } };
}

/** Each command with how it ended when it last ran. An earlier success says nothing once the same command has failed. */
const lastRuns = (evidence: Evidence[]): Map<string, number | null> => new Map(evidence.map((item) => [item.command, item.exitCode]));

/** What the round's commands showed, by the last run of each: which ended well, and which did not. A pass needs one that did, not all. */
function exitedWell(evidence: Evidence[]): string {
  const last = lastRuns(evidence);
  const name = (command: string) => (command.length > 60 ? `${command.slice(0, 59)}…` : command);
  const good = [...last].filter(([, code]) => code === 0).map(([command]) => name(command));
  const bad = [...last].filter(([, code]) => code !== 0).map(([command, code]) => `${name(command)} ended with ${code ?? 'no status'}`);
  return `${good.join(', ') || 'a check'} exited 0${bad.length ? `, and ${bad.join(', ')}` : ''}`;
}

export interface Decided {
  journal: Journal;
  decision: Decision;
  note: string;
}

/**
 * Decides after a Revalidate. Only a pass with no open findings, and a command that exited 0 in the same round, completes. The
 * same failure signature in two rounds in a row asks for a different approach; it does not end the run.
 */
export function decideRound(journal: Journal, now: number): Outcome<Decided> {
  const next = structuredClone(journal);
  const round = next.rounds.at(-1);
  if (!round || !hasRevalidate(round)) return { ok: false, reason: `Revalidate has not run in round ${round?.n ?? 1}. Record it, then decide.` };
  const check = round.entries.find((entry) => entry.stage === 'Revalidate')!;
  const passed = check.acceptance === 'pass' && check.open === 0 && [...lastRuns(check.evidence ?? []).values()].includes(0);
  let decision: Decision = passed ? 'complete' : 'continue';
  const excusedNote = check.excused?.length ? ` Excused, failing before the work: ${check.excused.join(', ')}.` : '';
  let note = passed ? `Round ${round.n} passed: ${exitedWell(check.evidence)}.${excusedNote}` : `Round ${round.n} is not passing yet. Start the next round at Investigate.`;
  if (!passed && check.signature) {
    const before = next.rounds.at(-2);
    const prior = before?.entries.find((entry) => entry.stage === 'Revalidate');
    if (prior?.signature === check.signature) {
      decision = 'change_approach';
      note = `The same failure (${check.signature}) in rounds ${before!.n} and ${round.n}. Try a different approach this time, not the same fix again.`;
    }
  }
  round.decision = decision;
  round.decisionNote = note;
  next.updatedAt = now;
  return { ok: true, value: { journal: next, decision, note } };
}

/** The rounds as a short table: one row each, with its result and the commands it folded in. */
export function journalTable(journal: Journal, last = 20): Array<{ round: number; stage: string; result: string; evidence: string; decision: string }> {
  const rows: Array<{ round: number; stage: string; result: string; evidence: string; decision: string }> = [];
  for (const round of journal.rounds.slice(-last)) {
    for (const entry of round.entries) {
      const result = entry.stage === 'Revalidate' ? `${entry.acceptance} · ${entry.open} open` : NEEDS_FINDINGS.has(entry.stage) ? `${entry.findings} found` : entry.summary.slice(0, 90);
      const evidence = entry.evidence.map((item) => `${item.command.slice(0, 60)} → ${item.exitCode ?? 'no exit'}`).join('; ');
      rows.push({ round: round.n, stage: entry.stage, result, evidence, decision: '' });
    }
    if (round.decision) rows.push({ round: round.n, stage: 'Decision', result: round.decision, evidence: round.decisionNote ?? '', decision: round.decision });
  }
  return rows;
}

/**
 * The note that keeps a run going while the journal has not recorded a complete round: null with no round, or when the last
 * round decided complete. An open round with no decision still holds. Only the journal's record counts, never what the model
 * says about its work.
 */
export function loopHoldNote(journal: Journal): string | null {
  const round = journal.rounds.at(-1);
  if (!round || round.decision === 'complete') return null;
  if (!round.decision) {
    const due = dueStage(round);
    const next = due ? `record ${due} next` : 'decide this round';
    return `Round ${round.n} is still open: ${next}. The loop goes on until the journal records a complete round.`;
  }
  return `Round ${round.n} is not finished: ${round.decisionNote ?? 'its checks are not passing yet.'} The loop goes on until the journal records a complete round; start the next round at Investigate.`;
}

/** Text for a compaction or a wake: the last rounds in a line each, so a model that lost them can pick up the thread. */
export function journalDigest(journal: Journal, last = 5): string {
  if (!journal.rounds.length) return '';
  const lines = [`Loop journal, ${journal.rounds.length} round(s) so far:`];
  for (const round of journal.rounds.slice(-last)) {
    const done = round.entries.map((entry) => entry.stage).join(', ') || 'nothing recorded';
    const last2 = round.entries.at(-1);
    lines.push(`- Round ${round.n}: ${done}.${round.decision ? ` Decision: ${round.decision}.` : ''}${last2 ? ` Last: ${last2.summary.slice(0, 200)}` : ''}`);
  }
  return lines.join('\n');
}
