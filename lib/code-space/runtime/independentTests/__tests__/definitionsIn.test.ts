import { describe, expect, it } from 'vitest';
import { definitionsIn } from '../spec';

const documents = [{ path: 'SPEC.md', text: '# Scoring\n\nAll about scoring.\n\n## Rules\n\nThe rules.\n\n### `calculateItemScore(flat, traits) → number`\n\nAn empty list of traits gives 0.\n\n### roundToHalf(value)\n\nClamped to 0 and 9.' }];

describe('what a document says about the calls a point names', () => {
  it('is the section of each call', () => {
    expect(definitionsIn(documents, 'calculateItemScore({ TR: 6.0 }, [])')).toContain('An empty list of traits gives 0.');
    const both = definitionsIn(documents, 'calculateItemScore({}, []) then roundToHalf(10)');
    expect(both).toContain('gives 0');
    expect(both).toContain('Clamped to 0 and 9.');
  });

  it('is nothing for ordinary words that happen to head a section', () => {
    expect(definitionsIn(documents, 'The behaviour matches the Rules of Scoring')).toBeUndefined();
    expect(definitionsIn(documents, 'exportCsv(rows)')).toBeUndefined();
  });
});
