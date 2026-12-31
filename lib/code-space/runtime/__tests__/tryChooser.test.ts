import { describe, expect, it } from 'vitest';
import { chooseTry, type CheckOutcome, type NewTest, type TryEvidence } from '../tryChooser';

const clean = (index: number, over: Partial<TryEvidence> = {}): TryEvidence => ({
  index,
  done: true,
  diff: `diff ${index}`,
  filesChanged: ['a.txt'],
  changedLines: 2,
  checks: [{ name: 'test', before: false, after: true }],
  ownVerified: true,
  deletedTests: false,
  unrelatedFiles: [],
  ...over,
});
const noJudge = { points: ['make a.txt say first'] };

describe('(a) the project checks, compared with the same checks before the change', () => {
  it('counts a regression against a try and not an old failure', async () => {
    const oldFailure: CheckOutcome[] = [{ name: 'lint', before: false, after: false }, { name: 'test', before: true, after: true }];
    const regress: CheckOutcome[] = [{ name: 'lint', before: false, after: false }, { name: 'test', before: true, after: false }];
    // Neither passes: try 1 fixes nothing, so it is only the best of two. Its old lint failure is not held against it.
    const choice = await chooseTry([clean(0, { checks: regress }), clean(1, { checks: oldFailure })], [], noJudge);
    expect(choice.ranking[0]).toMatchObject({ index: 1 });
    expect(choice.best).toBe(1);
    expect(choice.winner).toBeUndefined();
    expect(choice.ranking.find((item) => item.index === 1)!.reasons.join(' ')).not.toMatch(/breaks/);
    expect(choice.ranking.find((item) => item.index === 0)!.reasons.join(' ')).toMatch(/breaks 1 check that passed before: test/);
  });

  it('keeps nothing by itself when no try passes, and shows the best with what fails', async () => {
    const failing: CheckOutcome[] = [{ name: 'test', before: false, after: false }];
    const choice = await chooseTry([clean(0, { checks: failing }), clean(1, { checks: failing, changedLines: 9 })], [], noJudge);
    expect(choice.winner).toBeUndefined();
    expect(choice.best).toBe(0);
    expect(choice.reason).toMatch(/No try passes/);
  });

  it('does not let a try’s own word that it was verified decide when the project has no check commands', async () => {
    // Same size, so nothing else tells them apart: the self-report must not pick one, and nothing is kept by itself.
    const choice = await chooseTry([clean(0, { checks: [], ownVerified: false }), clean(1, { checks: [], ownVerified: true })], [], noJudge);
    expect(choice.winner).toBeUndefined();
    expect(choice.best).toBe(0);
    expect(choice.reason).toMatch(/could not be told apart/);
    expect(choice.reason).toMatch(/no project check ran/);
  });
});

describe('penalties: deleting or weakening tests, unrelated files, finishing without checks', () => {
  it('ranks down a try that deletes tests, even when it is otherwise equal and smaller', async () => {
    const choice = await chooseTry([clean(0, { deletedTests: true, changedLines: 1 }), clean(1, { changedLines: 50 })], [], noJudge);
    expect(choice.winner).toBe(1);
    expect(choice.ranking.find((item) => item.index === 0)!.reasons.join(' ')).toMatch(/deletes or weakens tests/);
  });

  it('does not stop a try from passing because it adds a file the request does not name; that only breaks a tie, and the reason says so', async () => {
    const choice = await chooseTry([clean(0, { unrelatedFiles: ['helper.js'], changedLines: 2 }), clean(1, { changedLines: 9 })], [], noJudge);
    expect(choice.ranking.find((item) => item.index === 0)!.passes).toBe(true);
    expect(choice.winner).toBe(1);
    expect(choice.ranking.find((item) => item.index === 0)!.reasons.join(' ')).toMatch(/changes files the request does not name: helper.js/);
  });

  it('keeps a single try that adds a helper file', async () => {
    const choice = await chooseTry([clean(0, { unrelatedFiles: ['helper.js'] })], [], noJudge);
    expect(choice.winner).toBe(0);
  });

  it('does not rank a try down for making no self-check claim, and nothing is kept on the word of either try', async () => {
    // Without project checks, neither try's word about itself decides: the smaller try is shown first, and nothing is kept by itself.
    const choice = await chooseTry([clean(0, { checks: [], ownVerified: false }), clean(1, { checks: [], ownVerified: true, changedLines: 40 })], [], noJudge);
    expect(choice.winner).toBeUndefined();
    expect(choice.best).toBe(0);
    expect(choice.reason).toMatch(/could not be told apart/);
    expect(choice.ranking.find((item) => item.index === 1)!.reasons.join(' ')).not.toMatch(/finished without its checks/);
  });

  it('with no project checks, a judge decides between equal tries, and its answer holds in both orders', async () => {
    const judge = async (first: string) => (first === 'diff 1' ? ('first' as const) : ('second' as const));
    const choice = await chooseTry([clean(0, { checks: [], ownVerified: true, changedLines: 9 }), clean(1, { checks: [], ownVerified: false, changedLines: 9 })], [], { points: noJudge.points, judge, random: () => 0.9 });
    expect(choice.winner).toBe(1);
    expect(choice.judged).toBe('consistent');
  });

  it('with no project checks, a fault reproduced and fixed still beats a try that does not fix it', async () => {
    const choice = await chooseTry([clean(0, { checks: [], reproduction: 'still_fails', changedLines: 1 }), clean(1, { checks: [], reproduction: 'fixed', changedLines: 20 })], [], noJudge);
    expect(choice.winner).toBe(1);
  });
});

describe('(b) every try’s new tests run against every other try’s code', () => {
  // Three tries. Try 0 passes its own tests but breaks the correct test that try 1 wrote, which try 2 also passes.
  const tries = [clean(0, { changedLines: 1 }), clean(1, { changedLines: 9 }), clean(2, { changedLines: 9 })];
  const tests: NewTest[] = [
    { author: 1, name: 'y: keeps the first line', failsOnBase: true, passesOn: [1, 2] },
    { author: 0, name: 'x: asserts a shortcut', failsOnBase: true, passesOn: [0] },
  ];

  it('ranks down the try whose code breaks another try’s agreed test', async () => {
    const choice = await chooseTry(tries, tests, noJudge);
    expect(choice.ranking[0]!.index).not.toBe(0);
    expect(choice.ranking.at(-1)!.index).toBe(0);
    expect(choice.ranking.find((item) => item.index === 0)!.reasons.join(' ')).toMatch(/fails 1 test that the other tries agree on/);
  });

  it('counts for nothing a test that passes on the unchanged code', async () => {
    const onBase: NewTest[] = [{ author: 1, name: 'y: passes already', failsOnBase: false, passesOn: [1, 2] }];
    const choice = await chooseTry([clean(0, { changedLines: 1 }), clean(1, { changedLines: 9 }), clean(2, { changedLines: 9 })], [{ author: 0, name: 'x', failsOnBase: true, passesOn: [0, 1, 2] }, ...onBase], noJudge);
    expect(choice.ranking[0]!.index).toBe(0);
  });

  it('counts for nothing a test that fails for all tries', async () => {
    const nothing: NewTest[] = [{ author: 1, name: 'y: wrong', failsOnBase: true, passesOn: [1] }];
    const choice = await chooseTry(tries, nothing, noJudge);
    // With only one try agreeing, nobody is ranked down for it.
    expect(choice.ranking.every((item) => !item.reasons.join(' ').includes('agree on'))).toBe(true);
  });
});

describe('(c) the reported fault', () => {
  it('prefers the try whose reproduction is fixed, when the earlier rules tie', async () => {
    const choice = await chooseTry([clean(0, { reproduction: 'still_fails', changedLines: 1 }), clean(1, { reproduction: 'fixed', changedLines: 20 })], [], noJudge);
    expect(choice.winner).toBe(1);
  });
});

describe('(d) the judge: only between tries that are still equal, both orders, ignored when the two answers differ', () => {
  it('is not asked when an earlier rule already decides', async () => {
    let asked = 0;
    const judge = async () => {
      asked++;
      return 'first' as const;
    };
    await chooseTry([clean(0, { deletedTests: true }), clean(1)], [], { points: noJudge.points, judge });
    expect(asked).toBe(0);
  });

  it('a judge that always prefers the first diff does not decide: its two answers disagree, so the smallest change wins', async () => {
    const seen: string[][] = [];
    const judge = async (first: string, second: string) => {
      seen.push([first, second]);
      return 'first' as const;
    };
    const choice = await chooseTry([clean(0, { changedLines: 30 }), clean(1, { changedLines: 4 })], [], { points: noJudge.points, judge, random: () => 0.1 });
    expect(seen).toHaveLength(2);
    // The second question swapped the order of the same two diffs.
    expect(seen[0]).toEqual([seen[1]![1], seen[1]![0]]);
    expect(choice.judged).toBe('ignored');
    expect(choice.winner).toBe(1);
  });

  it('lets a judge decide when both answers agree, and shows the diffs without model names', async () => {
    const judge = async (first: string, second: string, points: string[]) => {
      expect(points).toEqual(noJudge.points);
      expect(`${first}${second}`).not.toMatch(/model|provider/i);
      return first.includes('diff 1') ? 'first' : 'second';
    };
    const choice = await chooseTry([clean(0, { changedLines: 4 }), clean(1, { changedLines: 30 })], [], { points: noJudge.points, judge, random: () => 0.1 });
    expect(choice.judged).toBe('consistent');
    expect(choice.winner).toBe(1);
  });
});

describe('(e) the smallest change that meets the points', () => {
  it('decides between equal tries when nothing else does', async () => {
    const choice = await chooseTry([clean(0, { changedLines: 30, filesChanged: ['a.txt', 'b.txt'] }), clean(1, { changedLines: 4 })], [], noJudge);
    expect(choice.winner).toBe(1);
    expect(choice.judged).toBe('not_asked');
  });

  it('never keeps a try that did not finish', async () => {
    const choice = await chooseTry([clean(0, { done: false }), clean(1, { changedLines: 99 })], [], noJudge);
    expect(choice.winner).toBe(1);
    expect(choice.ranking.at(-1)!.index).toBe(0);
  });
});

describe('a check that could not run on the unchanged code', () => {
  it('earns no credit for a fix: a pass after, with no result before, is not a fix', async () => {
    const unknown: CheckOutcome[] = [{ name: 'lint', before: null, after: true }];
    const proven: CheckOutcome[] = [{ name: 'lint', before: false, after: true }];
    const choice = await chooseTry([clean(0, { checks: unknown }), clean(1, { checks: proven })], [], noJudge);
    expect(choice.winner).toBe(1);
  });
});

describe('the judge is asked only about tries that pass', () => {
  it('is not asked about two tries that both fail', async () => {
    let asked = 0;
    const failing: CheckOutcome[] = [{ name: 'test', before: true, after: false }];
    await chooseTry([clean(0, { checks: failing }), clean(1, { checks: failing })], [], {
      points: noJudge.points,
      judge: async () => {
        asked++;
        return 'first';
      },
    });
    expect(asked).toBe(0);
  });
});
