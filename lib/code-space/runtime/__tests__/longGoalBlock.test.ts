import { describe, expect, it } from 'vitest';
import { formatMissionBlock, type GoalBlockFacts, type MissionRecord } from '../missionStore';

// Long goals (W1): what the mission block tells the model after a compaction or a restart: the goal's own time, the done-when list
// with its state, the last check results, and the approaches that were ruled out, each with its reason.

const MIN = 60_000;
const HOUR = 60 * MIN;

function record(partial: Partial<MissionRecord> = {}): MissionRecord {
  return {
    version: 1, id: 'session-1', goal: 'Make the tests pass', acceptance: [], decisions: [], directions: [], rejections: [], blockers: [],
    openQuestions: [], budget: { turnsUsed: 12, spendUsd: 0, wallMsUsed: 0, tokensUsed: 0 }, ruledOut: [], updatedAt: 0, seq: 1, ...partial,
  };
}

function facts(partial: Partial<GoalBlockFacts> = {}): GoalBlockFacts {
  return { maxMs: 4 * HOUR, usedMs: 60 * MIN, leftMs: 3 * HOUR, outageMs: 0, doneWhen: [], checks: [], ...partial };
}

describe('the goal time in the mission block', () => {
  it('shows the time worked, the time left and when the goal ends, for a four-hour goal', () => {
    const block = formatMissionBlock(record(), { goal: () => facts() });
    expect(block).toMatch(/60 min worked of 4 h/);
    expect(block).toMatch(/180 min left/);
    expect(block).toMatch(/ends about \d{1,2}:\d{2}/);
    expect(block).toMatch(/waiting on the model provider is not counted/);
  });

  it('says that a quarter of the time is left, and asks for no new long work', () => {
    const block = formatMissionBlock(record(), { goal: () => facts({ usedMs: 3 * HOUR, leftMs: HOUR }) });
    expect(block).toMatch(/Less than a quarter of the time is left/);
    expect(block).toMatch(/start no new long work/);
  });

  it('says so again at a tenth, and only the tenth line then', () => {
    const block = formatMissionBlock(record(), { goal: () => facts({ usedMs: 3.7 * HOUR, leftMs: 18 * MIN }) });
    expect(block).toMatch(/Less than a tenth of the time is left/);
    expect(block).not.toMatch(/Less than a quarter/);
  });

  it('shows nothing of the goal time when the block has no goal (an ordinary run)', () => {
    expect(formatMissionBlock(record())).not.toMatch(/Goal time/);
  });
});

describe('the done-when list and the checks in the mission block', () => {
  it('lists each done-when item with its state, and each check with its last result', () => {
    const block = formatMissionBlock(record(), {
      goal: () => facts({
        doneWhen: [{ text: 'R1: the login test passes', state: 'open' }, { text: 'R2: the build passes', state: 'shown' }],
        checks: [{ command: 'npm run test', result: 'failed' }, { command: 'npm run lint' }],
      }),
    });
    expect(block).toMatch(/Done when \(1 of 2 shown\)/);
    expect(block).toMatch(/R1: the login test passes — open/);
    expect(block).toMatch(/R2: the build passes — shown/);
    expect(block).toMatch(/npm run test: failed/);
    expect(block).toMatch(/npm run lint: not run yet/);
  });
});

describe('approaches ruled out, with their reasons', () => {
  it('keeps each ruled-out approach with its reason in the block', () => {
    const block = formatMissionBlock(record({ ruledOut: [{ approach: 'a regex for nested quotes', reason: 'it cannot match nested quotes' }] }));
    expect(block).toMatch(/Ruled out/);
    expect(block).toMatch(/- a regex for nested quotes: it cannot match nested quotes/);
  });

  it('is left out when nothing was ruled out', () => {
    expect(formatMissionBlock(record())).not.toMatch(/Ruled out/);
  });
});
