/** Each topic the person lists gets a board: a five-slide deck must not lose its team page to a cover. */
import { describe, expect, it } from 'vitest';
import { checkPlan, listedTopics, topicsWithoutBoard } from '../plan';
import { LIVE_BRIEFS } from './live-briefs';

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

  it('reads the list from the brief when the model leaves it out, or leaves one off it', () => {
    for (const topics of [[], ['the problem', 'traction']]) {
      const checked = plan(topics, 'Cover', 'Problem', 'Product', 'Traction', 'The ask');
      expect(checked.ok ? '' : checked.errors[0]).toMatch(/asked for "the team"/);
    }
  });

  it('does not take a cover, or a board named for another topic, as the board for one', () => {
    const named = [{ name: 'Cover', purpose: 'Names the team' }, ...boards('Problem', 'Product', 'Traction'), { name: 'The ask', purpose: 'Back the team' }];
    expect(topicsWithoutBoard(['the team', 'the problem', 'the product', 'traction', 'the ask'], named, BRIEF)).toEqual(['the team']);
    expect(topicsWithoutBoard(['the team', 'the problem'], [{ name: 'Who we are', purpose: 'The team' }, ...boards('Problem')], BRIEF)).toEqual([]);
  });

  it('reads only a plain list: one live brief has one, and sentences and features are left alone', () => {
    expect(listedTopics(BRIEF)).toEqual(['the team', 'the problem', 'the product', 'traction', 'the ask']);
    expect(LIVE_BRIEFS.filter((b) => listedTopics(b.text).length > 0).map((b) => b.slug)).toEqual(['pitch-deck']);
    for (const other of ['A cover with a photo, a map and a date.', 'Include our logo.', 'Include that we raised money, that farms pay us today and that we are hiring.', 'Three pages for a shop that sells bread, cakes and tea all day long.']) expect(listedTopics(other)).toEqual([]);
    // Fewer boards than topics: one page can hold them all.
    expect(checkPlan({ kind: 'report', title: 'R', boards: [{ name: 'Report', purpose: 'The quarter' }] }, { given: BRIEF }).ok).toBe(true);
  });

  it('never demands a topic the person did not write, or any when none is given', () => {
    expect(topicsWithoutBoard(['competitors'], boards('Problem'), BRIEF)).toEqual([]);
    expect(topicsWithoutBoard(undefined, boards('Problem'), BRIEF)).toEqual([]);
    expect(topicsWithoutBoard(['the team'], boards('Problem'), undefined)).toEqual([]);
  });
});
