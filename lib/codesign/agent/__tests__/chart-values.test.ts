import { describe, expect, it } from 'vitest';
import { dropUngivenCharts, givenValuesIn } from '../figures';

// Deck 3 (pitch-deck-joined-3, traction board): a rising line with no data behind it, drawn under "14 commercial farms onboard".
const TRACTION = { kicker: 'Commercial traction', number: '14', trend: { labels: ['Jan', 'Feb', 'Mar'], values: [3, 9, 14] } };

describe('a line or bar needs three values the person gave', () => {
  it('counts only the values the brief gives', () => {
    expect(givenValuesIn([2, 14], 'We have 14 paying farms')).toBe(1);
    expect(givenValuesIn([2, 5, 14], '2 pilots, 5 sites and 14 paying farms')).toBe(3);
  });

  it('a chart with fewer than three given values is dropped, so the board is drawn without it', () => {
    expect(dropUngivenCharts(TRACTION, 'We have 14 paying farms and $2.4m raised')).toEqual({ kicker: 'Commercial traction', number: '14' });
  });

  it('a chart with three values the brief gives is kept', () => {
    expect(dropUngivenCharts(TRACTION, '3 pilots, 9 sites and 14 paying farms')).toEqual(TRACTION);
  });
});
