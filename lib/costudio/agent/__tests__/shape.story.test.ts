import { describe, expect, it } from 'vitest';
import { detectKind, planShape } from '../shape';

const CAT = "Make a 30 second film about a lighthouse keeper's cat who waits each night for the supply boat. Gentle and a little funny, told by a storyteller.";

describe('detectKind for story requests', () => {
  it('reads a storyteller film about a character as a story, the real film of the lighthouse cat', () => {
    expect(detectKind(CAT)).toBe('story');
  });

  it('reads the story words and a tale, fable or bedtime film as a story', () => {
    expect(detectKind('a short story about a fox')).toBe('story');
    expect(detectKind('a fable about a tortoise and a hare')).toBe('story');
    expect(detectKind('a bedtime film for children')).toBe('story');
    expect(detectKind('a tale of a lost kite')).toBe('story');
  });

  it('keeps the kind the request names first, so an advert that tells a story is still an advert', () => {
    expect(detectKind('a 15 second advert for our bakery, told as a story')).toBe('advert');
  });

  it('keeps product, explainer, event and memorial films as they were', () => {
    expect(detectKind('a 30 second product film for our new kettle')).toBe('product');
    expect(detectKind('explain how the loyalty card works in 30 seconds')).toBe('explainer');
    expect(detectKind('an event film for the open day on Saturday')).toBe('event');
    expect(detectKind('a memorial film about my dad who ran the bakery for 40 years')).toBe('tribute');
    expect(detectKind('a tribute to our teacher who retired')).toBe('tribute');
  });

  it('is an explainer when the request names no kind at all', () => {
    expect(detectKind('a film about the harbour in autumn')).toBe('explainer');
  });
});

describe('planShape for the lighthouse story', () => {
  it('plans six beats of a story, each with a role a story has, in 30 seconds', () => {
    const shape = planShape({ request: CAT });
    expect(shape.kind).toBe('story');
    expect(shape.seconds).toBe(30);
    expect(shape.shots.map((s) => s.role)).toEqual(['opening', 'want', 'trouble', 'try', 'turn', 'ending']);
    expect(shape.shots.reduce((sum, s) => sum + s.seconds, 0)).toBe(30);
  });
});

it('a voice alone does not make a film a story, where figures may be made up', () => {
  for (const ask of ['A narrated film about our quarterly results', 'A film with narration on how our water plant works', 'A company update told by our director']) expect(detectKind(ask), ask).not.toBe('story');
});
