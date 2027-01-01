import { describe, expect, it } from 'vitest';
import { ruledOutFromLines } from '../ruledOut';

// Round six W2.1 fix: the lines models really write are read (bullets, numbers, quotes, bold and italic), and only a bare "nothing" gives none.

const one = (line: string) => ruledOutFromLines(line).map((item) => `${item.approach} | ${item.reason}`);

describe('ruled-out lines in the forms models write', () => {
  it('reads a bullet and a bold label', () => {
    expect(one('- Ruled out: regex parsing because nested quotes break it')).toEqual(['regex parsing | nested quotes break it']);
    expect(one('**Ruled out:** regex parsing because nested quotes break it')).toEqual(['regex parsing | nested quotes break it']);
  });

  it('reads a number, italics and a quote mark', () => {
    expect(one('1. Ruled out: regex parsing because nested quotes break it')).toEqual(['regex parsing | nested quotes break it']);
    expect(one('_Ruled out: regex parsing because nested quotes break it_')).toEqual(['regex parsing | nested quotes break it']);
    expect(one('> "Ruled out: regex parsing because nested quotes break it"')).toEqual(['regex parsing | nested quotes break it']);
  });

  it('keeps an approach that begins with no, such as no-op caching', () => {
    expect(one('Ruled out: no-op caching because it hides the fault')).toEqual(['no-op caching | it hides the fault']);
  });

  it('gives nothing for a line that says there is nothing ruled out yet', () => {
    expect(one('Ruled out: nothing yet - still checking both')).toEqual([]);
    expect(one('- Ruled out: none')).toEqual([]);
    expect(one('**Ruled out:** not yet')).toEqual([]);
    expect(one('Ruled out: no')).toEqual([]);
  });

  it('gives nothing for a line that is not a ruled-out line', () => {
    expect(one('I have ruled out a network problem, so the cause is in the parser.')).toEqual([]);
  });
});
