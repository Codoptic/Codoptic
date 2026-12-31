import { describe, expect, it } from 'vitest';
import { filmSystemPrompt } from '../system';
import { planShape } from '../shape';
import { TOOL_SPECS } from '../tools';

const REQUEST = 'A 45 second story for my kids about a lighthouse keeper\'s cat who guides a lost fishing boat home in the fog. Kids. Warm storybook look.';

describe('the planning prompt', () => {
  const shape = planShape({ request: REQUEST });
  const sys = filmSystemPrompt(null, shape);

  it('stays under 2,500 tokens (about 10,000 characters) with the tool list and the request', () => {
    const chars = sys.length + JSON.stringify(TOOL_SPECS).length + REQUEST.length;
    expect(chars / 4).toBeLessThan(2500);
  });

  it('asks for plain shot names, a cast list, no words in pictures and new lines, in the reply\'s own shape', () => {
    expect(sys).toMatch(/plain words, such as "Bread on the counter"/);
    expect(sys).toMatch(/appears in two or more shots/);
    expect(sys).toMatch(/no words, signs or numbers/);
    expect(sys).toMatch(/says something new/);
    expect(sys).toMatch(/two or three short, plain sentences/);
    expect(sys).toMatch(/Say pictures are being made only when make_stills says so/);
  });

  it('gives each slot the most words its shot can carry, so the line is written to fit', () => {
    const first = shape.slots[0]!;
    expect(sys).toContain(`1 (opening, ${first.seconds}s, at most ${Math.floor((first.seconds * 170) / 60)} words)`);
  });
});

describe('the planning prompt for a told film', () => {
  it('asks for a line in every shot, with no two in a row silent, when the words ask for a storyteller', () => {
    const request = 'A 30 second advert for our bakery, told by a narrator.';
    const sys = filmSystemPrompt(null, planShape({ request, kind: 'advert', seconds: 30 }), request);
    expect(sys).toMatch(/Give every shot one short line of narration/);
    expect(sys).toMatch(/No two shots in a row may be without a line/);
  });

  it('does not add the told-film rule to an advert that does not ask for a voice', () => {
    const request = 'A 30 second advert for our bakery.';
    expect(filmSystemPrompt(null, planShape({ request, kind: 'advert', seconds: 30 }), request)).not.toMatch(/storyteller/);
  });
});
