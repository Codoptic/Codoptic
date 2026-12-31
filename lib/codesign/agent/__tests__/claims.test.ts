import { describe, expect, it } from 'vitest';
import { inventedFacts } from '../invented';
import type { Board, Design, DesignElement } from '../../types';
import { CLAIM_BRIEF, CLAIM_SET } from './claims-labelled';

function board(text: string): Board {
  const p = { id: 'e1', tag: 'p', style: {}, children: [{ text }] } as unknown as DesignElement;
  return { id: 'b1', name: 'Problem', page: 'p1', x: 0, y: 0, w: 1280, h: 720, kind: 'slide', root: { id: 'r', tag: 'div', style: {}, children: [p] } } as unknown as Board;
}

function design(text: string): Design {
  return { format: 1, id: 'd1', title: 'Demo', revision: 1, pages: [{ id: 'p1', name: 'Page 1' }], boards: [board(text)], notes: [], tokens: [], tweaks: [], states: {}, components: [], comments: [], assets: {}, createdAt: 0, updatedAt: 0 } as unknown as Design;
}

/** A sentence is flagged when the claim check finds a sample in it, against the person's brief. */
const flagged = (text: string) => inventedFacts(design(text), CLAIM_BRIEF).some((s) => s.facts.length > 0);

describe('claim check: the labelled set', () => {
  it('catches at least 85% of the invented claims and wrongly flags under 8% of the good sentences', () => {
    const invented = CLAIM_SET.filter(([, label]) => label === 'invented');
    const good = CLAIM_SET.filter(([, label]) => label !== 'invented');
    const missed = invented.filter(([text]) => !flagged(text)).map(([text]) => text);
    const wrong = good.filter(([text]) => flagged(text)).map(([text]) => text);
    const caught = (invented.length - missed.length) / invented.length;
    const wrongRate = wrong.length / good.length;
    // The counts are printed so the report can quote them exactly.
    console.info(`claims: invented ${invented.length}, caught ${invented.length - missed.length} (${(caught * 100).toFixed(1)}%); good ${good.length}, wrongly flagged ${wrong.length} (${(wrongRate * 100).toFixed(1)}%)`);
    if (missed.length) console.info(`claims missed: ${missed.join(' | ')}`);
    if (wrong.length) console.info(`claims wrongly flagged: ${wrong.join(' | ')}`);
    expect(CLAIM_SET.length).toBeGreaterThanOrEqual(60);
    expect(caught).toBeGreaterThanOrEqual(0.85);
    expect(wrongRate).toBeLessThan(0.08);
  });
});

describe('claim check: what the person gave is not a sample', () => {
  it('a claim the brief itself makes is not flagged', () => {
    expect(flagged('We have proven our pitch.')).toBe(true);
    expect(inventedFacts(design('Proven water savings across our farms.'), 'Proven water savings across our farms.')).toEqual([]);
  });
});

describe('claim check: how a claim is named and repaired', () => {
  it('a claim the brief does not give is named for checking in plain words', async () => {
    const { samplesLine } = await import('../invented');
    const line = samplesLine(inventedFacts(design('Solar powered with a ten-year battery life.'), CLAIM_BRIEF));
    expect(line).toContain('Check: ');
    expect(line).toContain('ten-year battery life');
  });

  it('the repair asks the model to say only what the brief supports, for each claim and each missing fact', async () => {
    const { factRepairPrompt } = await import('../brief-facts');
    const prompt = factRepairPrompt(['$2.4m'], ['ten-year battery life']);
    expect(prompt).toContain('$2.4m');
    expect(prompt).toContain('ten-year battery life');
    expect(prompt).toMatch(/only what the brief supports|say only/);
  });
});
