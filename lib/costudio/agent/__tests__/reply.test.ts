import { describe, expect, it } from 'vitest';
import { planReply } from '../reply';

const sentences = (s: string) => s.split(/(?<=[.?!])\s+/).filter(Boolean);

describe('planReply: two or three plain sentences', () => {
  it('says what the film is, what was left out, and what to do next', () => {
    const text = planReply({ title: 'Hill Street Bakery', kind: 'advert', shots: 6, seconds: 30, dropped: [], asks: ['When do you open? Say the hour.'], pictureMaker: false });
    expect(sentences(text).length).toBeGreaterThanOrEqual(2);
    expect(sentences(text).length).toBeLessThanOrEqual(3);
    expect(text.startsWith('Made "Hill Street Bakery": 6 shots, about 30 seconds')).toBe(true);
    expect(text).toContain('When do you open?');
    expect((text.match(/\?/g) ?? []).length).toBe(1);
  });

  it('never says pictures are being made when no picture maker is set up', () => {
    const text = planReply({ title: 'Crumb', kind: 'advert', shots: 6, seconds: 30, dropped: [], asks: [], pictureMaker: false });
    expect(text).not.toMatch(/generat|making|being made/i);
    expect(text).toContain('No picture maker is set up yet');
  });

  it('says which line was left out because it repeated another shot', () => {
    const text = planReply({ title: 'Crumb', kind: 'story', shots: 6, seconds: 30, dropped: [4], asks: [], pictureMaker: true });
    expect(text).toContain('Shot 4 has no line, because it said what an earlier shot said.');
    expect(text).toContain('Play shows a draft of the film at once.');
  });
});
