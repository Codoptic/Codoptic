/**
 * Chooses among the tries of a comparison by evidence, not by who wrote the most. Pure: the caller gathers the evidence
 * (tryEvidence.ts) and this module only ranks it. The order of the rules is fixed:
 *  (a) the project's checks on each copy, against the same checks before the change: a check that failed before counts
 *      against nobody; one that passed before and fails now counts against the try;
 *  penalties: deleted or weakened tests, files the request does not name, no checks at all;
 *  (b) every try's new tests run against every other try's code: a test counts only when it fails on the unchanged code
 *      and passes on its author's; it counts against a try only when most tries agree on it and that try fails it;
 *  (c) the reported fault, when the request has one: reproduced and fixed, or not;
 *  (d) a judge, only between tries still equal; asked twice with the order swapped, ignored when the answers differ;
 *  (e) the smallest change.
 * A try is kept by itself only when it passes: its checks are green, nothing it did is held against it, and it fixes
 * something or everything is green. Otherwise the best is shown with what fails, and nothing is kept.
 */

export type Verdict = 'first' | 'second' | 'tie';
/** Two diffs, shown in the order given, with the points taken from the request. Neither diff names a model. */
export type JudgeFn = (first: string, second: string, points: string[]) => Promise<Verdict>;

export interface CheckOutcome {
  name: string;
  /** Passed on the unchanged code. Null when the check could not run there: then a pass here is not a fix. */
  before: boolean | null;
  /** Passes on this try's copy. */
  after: boolean;
}

/** A test a try added or changed. `passesOn` lists every try whose code it passes, the author included. */
export interface NewTest {
  author: number;
  name: string;
  /** Fails on the unchanged code: a test that already passed there shows nothing. */
  failsOnBase: boolean;
  passesOn: number[];
}

export interface TryEvidence {
  index: number;
  /** Finished without being stopped or failing. */
  done: boolean;
  /** The try's change as a unified diff; what the judge reads. */
  diff: string;
  filesChanged: string[];
  changedLines: number;
  checks: CheckOutcome[];
  /**
   * The run's own word that its checks passed after its last edit. Shown to the person, never used to decide: with no project
   * check commands, a try's word about itself does not beat another try's.
   */
  ownVerified: boolean;
  deletedTests: boolean;
  /** Files the try changed that the request does not name and most tries did not touch. */
  unrelatedFiles: string[];
  reproduction?: 'fixed' | 'still_fails';
}

export interface ChooseOptions {
  points: string[];
  judge?: JudgeFn;
  /** Chooses the order the judge sees the two diffs in. Math.random by default; tests fix it. */
  random?: () => number;
}

export interface RankedTry {
  index: number;
  passes: boolean;
  /** Plain reasons, shown to the person. Empty for a try that is simply equal. */
  reasons: string[];
}

export interface Choice {
  /** Set only when a try passes: the only one that may be kept by itself. */
  winner?: number;
  /** When nothing passes, the top candidate: shown with what fails. Nothing is kept. */
  best?: number;
  ranking: RankedTry[];
  reason: string;
  judged: 'consistent' | 'ignored' | 'not_asked';
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

interface Scored {
  ev: TryEvidence;
  candidate: boolean;
  passes: boolean;
  regressions: CheckOutcome[];
  fixed: number;
  penalties: string[];
  /** Files outside the request that only this try changed: a tie-breaker, never a reason to stop it passing. */
  unrelated: number;
  broke: number;
  reproFails: boolean;
  reasons: string[];
  /** Ordering keys for (a), penalties, (b), (c). Lower is better. */
  keys: number[];
}

/** How many agreed tests each try fails. A test counts when it fails on the unchanged code, passes on its author's, and most candidate tries pass it. */
function agreedBreaks(candidates: TryEvidence[], tests: NewTest[]): Map<number, number> {
  const ids = new Set(candidates.map((item) => item.index));
  const broke = new Map<number, number>();
  for (const test of tests) {
    if (!ids.has(test.author) || !test.failsOnBase || !test.passesOn.includes(test.author)) continue;
    const supporters = test.passesOn.filter((index) => ids.has(index)).length;
    if (supporters * 2 <= candidates.length) continue;
    for (const candidate of candidates) {
      if (!test.passesOn.includes(candidate.index)) broke.set(candidate.index, (broke.get(candidate.index) ?? 0) + 1);
    }
  }
  return broke;
}

function score(ev: TryEvidence, broke: number): Scored {
  const candidate = ev.done && ev.filesChanged.length > 0;
  const noChecks = ev.checks.length === 0;
  const regressions = ev.checks.filter((check) => check.before === true && !check.after);
  const fixed = ev.checks.filter((check) => check.before === false && check.after).length;
  const reproFails = ev.reproduction === 'still_fails';
  const penalties: string[] = [];
  if (ev.deletedTests) penalties.push('deletes or weakens tests');
  const unrelated = ev.unrelatedFiles.length;
  // A check that failed before and still fails is an old failure: it passes this test neither way, but it is not held against the try.
  // With no project checks nothing can be shown to pass: only a reproduced fault that is fixed counts for a try, and the judge
  // may choose among the rest. The try's own word about itself decides nothing.
  const green = noChecks || ev.checks.every((check) => check.after || check.before === false);
  const progress = noChecks ? ev.reproduction === 'fixed' : fixed > 0 || ev.checks.every((check) => check.after);
  const passes = candidate && broke === 0 && regressions.length === 0 && penalties.length === 0 && green && progress && !reproFails;

  const reasons: string[] = [];
  if (!ev.done) reasons.push('did not finish');
  else if (!ev.filesChanged.length) reasons.push('changed no files');
  if (regressions.length) reasons.push(`breaks ${plural(regressions.length, 'check')} that passed before: ${regressions.map((item) => item.name).join(', ')}`);
  reasons.push(...penalties);
  if (noChecks) reasons.push('no project check ran on it');
  if (unrelated) reasons.push(`also changes files the request does not name: ${ev.unrelatedFiles.slice(0, 3).join(', ')}`);
  if (broke) reasons.push(`fails ${plural(broke, 'test')} that the other tries agree on`);
  if (reproFails) reasons.push('does not fix the reported fault');
  const failingNow = ev.checks.filter((check) => !check.after).map((item) => item.name);
  if (candidate && !passes && failingNow.length) reasons.push(`fails: ${failingNow.join(', ')}`);

  return {
    ev, candidate, passes, regressions, fixed, penalties, unrelated, broke, reproFails, reasons,
    keys: [passes ? 0 : candidate ? 1 : 2, regressions.length, penalties.length, -fixed, broke, reproFails ? 1 : 0],
  };
}

const sameKeys = (a: number[], b: number[]) => a.every((value, i) => value === b[i]);

type Duel = { winner: TryEvidence['index'] | null; status: 'consistent' | 'ignored' };

/** The judge sees the two diffs in one order, then in the other. Only an answer that holds in both orders counts. */
async function duel(a: Scored, b: Scored, judge: JudgeFn, points: string[], random: () => number): Promise<Duel> {
  const aFirst = random() < 0.5;
  const [x, y] = aFirst ? [a, b] : [b, a];
  const first = await judge(x.ev.diff, y.ev.diff, points);
  const second = await judge(y.ev.diff, x.ev.diff, points);
  const w1 = first === 'first' ? x : first === 'second' ? y : null;
  const w2 = second === 'first' ? y : second === 'second' ? x : null;
  if (first === 'tie' && second === 'tie') return { winner: null, status: 'consistent' };
  if (w1 && w1 === w2) return { winner: w1.ev.index, status: 'consistent' };
  return { winner: null, status: 'ignored' };
}

const STAGE_WORDS = [
  '',
  'the others break a check that passed before',
  'the others delete or weaken tests, change files the request does not name, or finish without checks',
  'it fixes more checks that failed before',
  'the others fail a test that most tries agree on',
  'the others do not fix the reported fault',
];

/** Ranks the tries and says why. The caller keeps the winner only when there is one. */
export async function chooseTry(tries: TryEvidence[], tests: NewTest[], options: ChooseOptions): Promise<Choice> {
  const random = options.random ?? Math.random;
  const noProjectChecks = tries.every((item) => item.checks.length === 0);
  const candidates = tries.filter((item) => item.done && item.filesChanged.length > 0);
  const broke = agreedBreaks(candidates, tests);
  const scored = tries.map((ev) => score(ev, broke.get(ev.index) ?? 0));
  // (e): the smallest change. Files outside the request come first as a tie-breaker, so a helper file never stops a try passing.
  const bySize = (a: Scored, b: Scored) => a.unrelated - b.unrelated || a.ev.changedLines - b.ev.changedLines || a.ev.filesChanged.length - b.ev.filesChanged.length || a.ev.index - b.ev.index;
  const compareKeys = (a: Scored, b: Scored) => {
    for (let i = 0; i < a.keys.length; i++) if (a.keys[i] !== b.keys[i]) return a.keys[i]! - b.keys[i]!;
    return 0;
  };
  scored.sort((a, b) => compareKeys(a, b) || bySize(a, b));

  // (d): only among candidates whose keys are all equal. The champion is the first of each equal group.
  let judged: Choice['judged'] = 'not_asked';
  const judgedWinners = new Set<number>();
  const ordered: Scored[] = [];
  for (let start = 0; start < scored.length; ) {
    let end = start + 1;
    while (end < scored.length && scored[start]!.candidate && scored[end]!.candidate && sameKeys(scored[start]!.keys, scored[end]!.keys)) end++;
    const group = scored.slice(start, end);
    // The judge decides only between tries that pass: where none passes, nothing is kept and the judge would only reorder the display.
    // Judged only between tries that pass, or, with no project checks, between candidates the fault does not rule out.
    const judgeable = group[0]!.passes || (noProjectChecks && group[0]!.candidate && !group[0]!.reproFails);
    if (group.length > 1 && options.judge && judgeable) {
      let champion = group[0]!;
      for (const challenger of group.slice(1)) {
        const result = await duel(champion, challenger, options.judge, options.points, random);
        if (result.status === 'consistent') judged = 'consistent';
        else if (judged !== 'consistent') judged = 'ignored';
        if (result.winner !== null) {
          champion = result.winner === challenger.ev.index ? challenger : champion;
          judgedWinners.add(champion.ev.index);
        }
      }
      const rest = group.filter((item) => item !== champion).sort(bySize);
      ordered.push(champion, ...rest);
    } else ordered.push(...group);
    start = end;
  }

  const ranking: RankedTry[] = ordered.map((item) => ({ index: item.ev.index, passes: item.passes, reasons: item.reasons }));
  const top = ordered[0];
  const topCandidate = top?.candidate ? top : undefined;
  const runnerUp = ordered[1];
  if (noProjectChecks && topCandidate) {
    const n = topCandidate.ev.index + 1;
    if (judgedWinners.has(topCandidate.ev.index)) return { winner: topCandidate.ev.index, ranking, reason: `No project check ran, and a judge preferred Try ${n}'s change, with the same answer in both orders.`, judged };
    if (topCandidate.passes) return { winner: topCandidate.ev.index, ranking, reason: `No project check ran, but Try ${n} reproduces the reported fault and fixes it.`, judged };
    // Nothing separates the tries but their own word, so nothing is kept by itself. The smallest change is shown first.
    const others = runnerUp?.candidate ? `; Try ${runnerUp.ev.index + 1} is the next closest` : '';
    return { best: topCandidate.ev.index, ranking, reason: `The tries could not be told apart: no project check ran, and no judge preferred one. Nothing was kept by itself; Try ${n} is shown first${others}.`, judged };
  }
  if (topCandidate?.passes) {
    const stage = describeStage(topCandidate, runnerUp, judgedWinners.has(topCandidate.ev.index));
    const reason = `Try ${topCandidate.ev.index + 1} passes the checks${runnerUp ? ` and ${stage}` : ''}.`;
    return { winner: topCandidate.ev.index, ranking, reason, judged };
  }
  if (topCandidate) {
    return {
      best: topCandidate.ev.index,
      ranking,
      reason: `No try passes every check, so nothing was kept. Try ${topCandidate.ev.index + 1} is closest: ${topCandidate.reasons.join('; ') || 'it is not proven to pass'}.`,
      judged,
    };
  }
  return { ranking, reason: 'No try finished with a change, so nothing was kept.', judged };
}

/** The first rule on which the winner is better than the try behind it, in plain words. */
function describeStage(winner: Scored, runnerUp: Scored | undefined, byJudge: boolean): string {
  if (!runnerUp) return 'the others did not finish with a passing change';
  if (byJudge && sameKeys(winner.keys, runnerUp.keys)) return 'a judge preferred its change, with the same answer in both orders';
  for (let i = 0; i < winner.keys.length; i++) if (winner.keys[i] !== runnerUp.keys[i]) return STAGE_WORDS[i] || 'it is the smallest change that meets the points';
  return 'it is the smallest change that meets the points';
}
