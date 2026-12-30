/** Each topic the person lists gets a board: a five-slide deck must not lose its team page to a cover. */
import { describe, expect, it } from 'vitest';
import { checkPlan, topicsWithoutBoard } from '../plan';

const BRIEF = 'I need a 5-slide pitch deck. Cover the team, the problem, the product, traction and the ask.';
const boards = (...names: string[]) => names.map((name) => ({ name, purpose: `Says the ${name.toLowerCase()}` }));
const plan = (topics: string[], ...names: string[]) => checkPlan({ kind: 'deck', title: 'Deck', topics, boards: boards(...names) }, { given: BRIEF });

describe('topics the person listed', () => {
  it('sends back a plan with no board for one, and says to drop the cover', () => {
    const checked = plan(['the team', 'the problem', 'the product', 'traction', 'the ask'], 'Cover', 'Problem', 'Product', 'Traction', 'The ask');
    expect(checked.ok).toBe(false);
    expect(checked.ok ? '' : checked.errors[0]).toMatch(/asked for "the team".*leave out "Cover"/);
  });

  it('accepts a plan with a board for each', () => {
    expect(plan(['the team', 'the problem', 'the product', 'traction', 'the ask'], 'Team', 'Problem', 'Product', 'Traction', 'The ask').ok).toBe(true);
  });

  it('never demands a topic the person did not write, or any when none is given', () => {
    expect(topicsWithoutBoard(['competitors'], boards('Problem'), BRIEF)).toEqual([]);
    expect(topicsWithoutBoard(undefined, boards('Problem'), BRIEF)).toEqual([]);
    expect(topicsWithoutBoard(['the team'], boards('Problem'), undefined)).toEqual([]);
  });
});
