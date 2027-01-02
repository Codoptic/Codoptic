import path from 'node:path';
import type { ProviderSession } from '@/lib/agent/providers';
import { isTestPath } from '../completionEvidence';
import { listRepositoryFiles } from '../repoMap';
import type { TerminalCommand } from '../terminalPolicy';
import type { CodeAgentContext } from '../toolExecutor';
import { asBefore } from '../validationBaseline';
import { onlyCommentsChanged } from '../verificationPolicy';
import { faultReport, saidIn, testIndependently, type IndependentResult } from './tester';
import { CheckClock } from './checkClock';
import { lackingFor, lackingForAgent, lackingResult } from './described';

/** One round of the independent check inside a run: whether it applies, what it is asked, and what is said about it. */

/** Rounds in which faults go back to the agent. After that the run ends and says what is still wrong. */
export const RUN_ROUNDS = 2;
export const GOAL_ROUNDS = 4;
const ROUND_LIMIT_MS = 8 * 60_000;
/** After that, time to finish what was found: comparing the faults with how it was before. */
const WIND_UP_MS = 2 * 60_000;
const EARLIER_CHARS = 6_000;
const CODE = /\.(?:[cm]?[jt]sx?|py|go)$/;

export interface IndependentState {
  result: IndependentResult;
  /** The changed files as they were when it ran: the same files are not checked twice. */
  mark: string;
  rounds: number;
  /** The last round that called the code, when this one only found that some of it is not there: its points and probes are used again. */
  called?: IndependentResult;
}

type Ctx = Pick<CodeAgentContext, 'root' | 'ledger' | 'emit' | 'emitRuntime' | 'runId' | 'autonomy' | 'personSaid' | 'independent' | 'agreedPoints' | 'checkAhead'>;

/** Code in languages the check has no runner for. Named as they are, so the person sees which part was not checked. */
const LANGUAGES: Array<[RegExp, string]> = [
  [/\.go$/, 'Go'], [/\.rs$/, 'Rust'], [/\.java$/, 'Java'], [/\.kt$/, 'Kotlin'], [/\.swift$/, 'Swift'], [/\.rb$/, 'Ruby'], [/\.cs$/, 'C#'],
  [/\.(?:c|cc|cpp|cxx|h|hpp)$/, 'C/C++'], [/\.php$/, 'PHP'], [/\.dart$/, 'Dart'], [/\.sql$/, 'SQL'],
];

/** The languages among these files that the check cannot call, in a fixed order. Prose and the languages it can call are left out. */
export function unverifiedLanguages(files: string[]): string[] {
  const found = new Set<string>();
  for (const file of files) for (const [pattern, name] of LANGUAGES) if (pattern.test(file)) found.add(name);
  return LANGUAGES.map(([, name]) => name).filter((name) => found.has(name));
}

/** The note naming what was not checked, or null when everything the change holds was checked. Go is checked when its own bench ran. */
export function uncheckedBeside(result: IndependentResult, changed: string[], ledgerFiles: string[]): string | null {
  const all = unverifiedLanguages(ledgerFiles);
  const goBench = changed.some((file) => file.endsWith('.go')) && !changed.some((file) => /\.(?:[cm]?[jt]sx?|py)$/.test(file));
  const missing = result.status === 'no_runner' ? all : all.filter((name) => !(name === 'Go' && goBench));
  return missing.length ? `not checked: ${missing.join(', ')}` : null;
}

export const markOf = (ctx: Ctx) => Array.from(ctx.ledger, ([file, entry]) => `${file}:${entry.deleted ? 'gone' : entry.afterContent}`).sort().join('\0');

/** The source files a check could call. None for prose, tests, styles, or a change of comments alone. */
export function checkableFiles(ledger: CodeAgentContext['ledger']): string[] {
  const files = Array.from(ledger).filter(([file, entry]) => !entry.deleted && CODE.test(file) && !isTestPath(file) && !file.startsWith('.agent/') && !/(?:^|\/)[\w.-]+\.config\.[cm]?[jt]s$/.test(file));
  return onlyCommentsChanged(files.map(([, entry]) => entry)) ? [] : files.map(([file]) => file);
}

/** The person's own words: what they ask now, with earlier messages only as background. */
export function requestText(prompt: string, said: string[] = [], condition?: string): string {
  const earlier = said.filter((text) => text.trim() && text.trim() !== prompt.trim()).join('\n\n').slice(-EARLIER_CHARS);
  return [
    earlier ? `Said earlier in the conversation. Background only: list no point for it unless the request below carries it on.\n<earlier>\n${earlier}\n</earlier>` : '',
    prompt,
    condition && condition.trim() !== prompt.trim() ? `It is finished when: ${condition}` : '',
  ].filter(Boolean).join('\n\n');
}

/** Checks the change, or returns the last result when nothing changed since. Null when there is nothing to check or it was stopped. */
export async function independentRound(ctx: Ctx, input: { session?: ProviderSession; prompt: string; condition?: string; answer?: string; validation?: TerminalCommand[]; signal?: AbortSignal; test?: typeof testIndependently; /** Run again even when nothing changed: an unsettled check is not an answer. */ fresh?: boolean; /** Others still reading the project: the original files are put back for the comparison only once they are done. */ readers?: Promise<unknown> }): Promise<IndependentState | null> {
  const { session, signal } = input;
  const changed = checkableFiles(ctx.ledger);
  if (!session || signal?.aborted || ctx.autonomy === 'suggest_only') return null;
  if (!changed.length) {
    // Nothing the check can call, but code in a language it has no runner for: say which, rather than that nothing could be called.
    const unchecked = unverifiedLanguages(Array.from(ctx.ledger, ([file, entry]) => (entry.deleted ? '' : file)).filter(Boolean));
    if (!unchecked.length) return null;
    return { result: { status: 'no_runner', points: [], held: [], faults: [], open: [], probes: {}, outputs: {}, note: `not checked: ${unchecked.join(', ')}` }, mark: markOf(ctx), rounds: ctx.independent?.rounds ?? 0 };
  }
  const mark = markOf(ctx);
  // The same files with the same words are the same answer; an answer to its faults is weighed even when no file changed.
  if (!input.fresh && ctx.independent?.mark === mark && !(input.answer && ctx.independent.result.status === 'failed')) return ctx.independent;
  const status = (title: string, state: 'running' | 'success' | 'warning') => ctx.emit({ type: 'agent_status', status: { id: `status:${ctx.runId}:independent`, title, phase: 'independent_check', status: state, createdAt: Date.now() } });
  await status('Checking the result against your request', 'running');
  await ctx.emitRuntime('review.started', { critic: 'independent-tests' });
  const timeUp = AbortSignal.timeout(ROUND_LIMIT_MS);
  const timing = new CheckClock();
  const over = new AbortController();
  const deadline = over.signal;
  let clock = setTimeout(() => over.abort(), ROUND_LIMIT_MS + WIND_UP_MS);
  let result: IndependentResult;
  const called = ctx.independent?.result.lacking ? ctx.independent.called : ctx.independent?.result;
  try {
    const asked: Parameters<typeof testIndependently>[0] = {
      session,
      clock: timing,
      root: ctx.root,
      request: requestText(input.prompt, ctx.personSaid, input.condition),
      changed,
      written: new Set(Array.from(ctx.ledger.keys(), (file) => file.split(path.sep).join('/'))),
      projectFiles: await listRepositoryFiles(ctx.root),
      validation: input.validation,
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      timeUp,
      points: ctx.agreedPoints,
      prepared: (names) => ctx.checkAhead?.take(names) ?? Promise.resolve(null),
      previous: called?.points.length ? called : undefined,
      answer: input.answer,
      asBefore: async (work) => {
        if (input.readers) {
          // Waiting for them is not time the check takes.
          clearTimeout(clock);
          await input.readers.catch(() => undefined);
          signal?.throwIfAborted();
          clock = setTimeout(() => over.abort(), WIND_UP_MS);
        }
        return asBefore(ctx.root, ctx.ledger, work);
      },
      before: (file) => {
        const entry = ctx.ledger.get(file);
        return entry && (entry.existedBefore ? entry.beforeContent : null);
      },
    };
    // What is not there at all is said first: it takes no probe, and the list of what to call is made from what is there.
    const found = await lackingFor(asked);
    result = found ? lackingResult(found) : await (input.test ?? testIndependently)(asked);
  } catch (error) {
    if (signal?.aborted) return null;
    const why = deadline.aborted ? `It was not done after ${(ROUND_LIMIT_MS + WIND_UP_MS) / 60_000} minutes.` : error instanceof Error ? error.message : String(error);
    result = { status: 'unavailable', points: [], held: [], faults: [], open: [], probes: {}, outputs: {}, note: why };
  } finally {
    clearTimeout(clock);
  }
  // Code in a language the check did not call is named beside the result of what it did call (a mixed change, or no runner at all).
  const unchecked = uncheckedBeside(result, changed, Array.from(ctx.ledger, ([file, entry]) => (entry.deleted ? '' : file)).filter(Boolean));
  if (unchecked) result = { ...result, note: unchecked };
  // Writing what was missing is progress, not a dispute: a round that found less missing than the last does not count towards giving up.
  const missed = ctx.independent?.result.lacking?.length;
  const spared = result.lacking ? missed === undefined || result.lacking.length < missed : false;
  ctx.independent = { result, mark, rounds: (ctx.independent?.rounds ?? 0) + (spared ? 0 : 1), ...(result.lacking && called ? { called } : {}) };
  const settled = result.status === 'passed' || result.status === 'failed';
  await ctx.emitRuntime('review.completed', { critic: 'independent-tests', summary: independentSummary(result), success: result.status !== 'unavailable', verdict: result.status === 'failed' ? 'concerns' : settled ? 'pass' : 'unknown', transcript: false, timing: timing.report() });
  await status(independentSummary(result), settled ? 'success' : 'warning');
  return ctx.independent;
}

/**
 * What a check result lets a goal or a run say. Held and not checkable both let the work stand: the second says plainly that nothing
 * here can run the check. Faults send the work back. Anything else is unsettled, and never passes as met.
 */
export type CheckVerdict =
  | { kind: 'held'; /** Points it could not settle, when most were. */ open?: string[] }
  | { kind: 'faults' }
  | { kind: 'not_checkable'; reason: string }
  | { kind: 'unsettled'; reason: string };

/**
 * `agreed` is how many points the request had agreed before the work began. Null state: the check did not run. Under suggest-only
 * nothing was written, so the check is not run on purpose, and that is said rather than read as unsettled.
 */
export function checkVerdict(state: IndependentState | null, agreed: number, autonomy?: string): CheckVerdict {
  const result = state?.result;
  const note = result?.note?.replace(/[.\s]+$/, '');
  if (!result && autonomy === 'suggest_only') return { kind: 'not_checkable', reason: 'the changes were only proposed, so nothing was run against them' };
  if (!result) {
    return agreed ? { kind: 'unsettled', reason: 'nothing was checked against the points agreed for the request' } : { kind: 'not_checkable', reason: 'the change has no code that a check can call' };
  }
  switch (result.status) {
    case 'failed': return { kind: 'faults' };
    // The tester already refuses to pass when too little could be checked. What is left open is named: a run says it, a goal has it shown.
    case 'passed': {
      const open = [...result.points.filter((point) => result.open.includes(point.id)).map((point) => point.requirement), ...(result.unread ? [unreadWords(result.unread)] : [])];
      return open.length ? { kind: 'held', open } : { kind: 'held' };
    }
    case 'no_runner': return { kind: 'not_checkable', reason: note || 'this project has no test runner the check can use' };
    case 'nothing_to_check':
      return agreed ? { kind: 'unsettled', reason: 'the check found nothing to call, though the request has agreed points' } : { kind: 'not_checkable', reason: note || 'the request asks for nothing that calling the code shows' };
    case 'unavailable': {
      const open = result.points.filter((point) => result.open.includes(point.id)).map((point) => point.requirement);
      return { kind: 'unsettled', reason: open.length ? `not settled: ${open.join('; ')}` : note || 'the check could not run' };
    }
  }
}

/** An open point with the words it was taken from, and whether a document the request follows says them rather than the request itself. */
export function openPoint(requirement: string, result: IndependentResult, request: string): { point: string; words?: string; ofDocument?: boolean } {
  const point = result.points.find((item) => item.requirement === requirement);
  if (!point?.asked) return { point: requirement };
  return { point: requirement, words: point.asked, ofDocument: Boolean(result.documents?.length && point.passage && !saidIn(request, point.asked)) };
}

const unreadWords = (parts: number) => `${parts} part${parts === 1 ? '' : 's'} of the document it follows ${parts === 1 ? 'was' : 'were'} not read in time`;

export function independentSummary(result: IndependentResult): string {
  if (result.status === 'nothing_to_check') return 'Nothing in the request could be checked by calling the code';
  if (result.status === 'no_runner') return result.note?.startsWith('not checked') ? result.note : 'Nothing here can run the independent check: no test runner';
  const named = result.note?.startsWith('not checked') ? `; ${result.note}` : '';
  if (result.status === 'unavailable') return (result.points.length ? `Independent check: too little could be checked (${result.held.length} of ${result.points.length})` : result.note?.startsWith('not checked') ? result.note : 'The independent check could not run') + (result.points.length ? named : '');
  if (result.lacking) return `Independent check: ${result.lacking.length} function${result.lacking.length === 1 ? '' : 's'} the document describes ${result.lacking.length === 1 ? 'is' : 'are'} not there`;
  const open = `${result.open.length ? `, ${result.open.length} not settled` : ''}${result.unread ? `, ${unreadWords(result.unread)}` : ''}`;
  return (result.faults.length ? `Independent check: ${result.faults.length} of ${result.points.length} points are wrong${open}` : `Independent check: ${result.held.length} of ${result.points.length} points hold${open}`) + named;
}

export function faultsForAgent(result: IndependentResult): string {
  if (result.lacking) return lackingForAgent(result);
  return `Someone who has not seen your code or your tests worked out what the request demands, called your code, and found this:\n\n${faultReport(result)}\n\nFor each: call the code the same way and look. The request, and any document it says to follow, decide and not this finding: where their words say what the code already does, leave it. If the finding holds, fix the cause in the code, also where the same mistake shows for other inputs, and correct any test of yours that expects the wrong result. Never change a test only to make it pass. If a finding is about code the request does not mention, or is mistaken, leave the code as it is and say why in your final summary: that is weighed. Then finish with attempt_completion. The same calls are made again.`;
}

/** Short lines for the person: what is still wrong. */
export const faultLines = (result: IndependentResult): string[] => result.faults.map(({ point, why }) => `${point.requirement} ${why}`.slice(0, 400));
