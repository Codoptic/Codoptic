import { describe, expect, it } from 'vitest';
import type { Draft } from '../checks';
import { pictureWords } from '../pictures';
import { detectKind, planShape } from '../shape';
import { addTitleCards, whenAndWhere } from '../titles';

const BAKERY = 'Make a 30 second advert for Hill Street Bakery. We bake sourdough and rye every morning and open 6am to 2pm on Hill Street.';
const FETE = '15 second teaser for our school fete on Saturday 14 March, 10am to 3pm, at Glenroy Primary. Rides, cake stall, plants.';
const shot = (title: Draft['shots'][number]['title'] = null): Draft['shots'][number] => ({ name: 'a', picture: 'a loaf', line: '', title, seconds: 4, move: 'hold' });
const draft = (kind: string, title: string, shots = [shot(), shot(), shot()]): Draft => ({ kind, title, purpose: '', audience: '', shots }) as Draft;

describe('title cards', () => {
  it('copies the day, the time and the place from the request', () => {
    expect(whenAndWhere(FETE)).toBe('Saturday 14 March · 10am to 3pm · Glenroy Primary');
    expect(whenAndWhere(BAKERY)).toBe('6am to 2pm · Hill Street');
    expect(whenAndWhere('An ad for my plumbing business')).toBe('');
    expect(whenAndWhere('Come every friday from 5:30 to 7:00')).toBe('Every friday · 5:30 to 7:00');
  });
  it('puts the name over the opening and the facts over the end of a film that asks the viewer to come', () => {
    const film = draft('trailer', 'Glenroy Primary Fete');
    addTitleCards(film, FETE);
    expect(film.shots.map((s) => s.title?.text ?? null)).toEqual(['Glenroy Primary Fete', null, 'Saturday 14 March · 10am to 3pm · Glenroy Primary']);
  });
  it('names who the film is for on the last card when the opening does not, and says a place once', () => {
    const film = draft('advert', 'Baked This Morning');
    addTitleCards(film, BAKERY);
    expect(film.shots.at(-1)!.title?.text).toBe('Hill Street Bakery · 6am to 2pm');
    const named = draft('advert', 'Hill Street Bakery');
    addTitleCards(named, BAKERY);
    expect(named.shots.at(-1)!.title?.text).toBe('6am to 2pm · Hill Street');
  });
  it('keeps a title the planner wrote, shortens a long name, and gives a story no facts card', () => {
    const own = draft('advert', 'Hill Street Bakery', [shot({ text: 'Up before dawn', place: 'centre' }), shot()]);
    addTitleCards(own, BAKERY);
    expect(own.shots[0]!.title?.text).toBe('Up before dawn');
    const long = draft('story', 'The Lighthouse Cat — how one small light brought a boat back home');
    addTitleCards(long, 'A story at Glenroy at 10am');
    expect(long.shots.map((s) => s.title?.text ?? null)).toEqual(['The Lighthouse Cat', null, null]);
  });
});

describe('a title that only names its place in the plan', () => {
  it('is dropped, and the opening shows the film’s name', () => {
    const film = draft('story', 'The Keeper\'s Cat', [shot({ text: 'Opening', place: 'centre' }), shot({ text: 'Scene 2', place: 'centre' }), shot({ text: 'Ending', place: 'centre' })]);
    addTitleCards(film, 'A story about a cat');
    expect(film.shots.map((s) => s.title?.text ?? null)).toEqual(['The Keeper\'s Cat', null, null]);
  });
  it('is kept when it says something', () => {
    const film = draft('story', 'The Keeper\'s Cat', [shot({ text: 'Opening night', place: 'centre' }), shot(), shot({ text: 'The End', place: 'centre' })]);
    addTitleCards(film, 'A story about a cat');
    expect(film.shots.map((s) => s.title?.text ?? null)).toEqual(['Opening night', null, 'The End']);
  });
});

describe('picture words', () => {
  it('keeps an apostrophe, and still takes out a quoted sign', () => {
    const said = 'He settles his old driver\'s cap on the smallest boy\'s head while the others laugh.';
    expect(pictureWords(said)).toMatchObject({ text: said, changed: false });
    expect(pictureWords('The birthday man’s hands on the brass controls of the engine’s cab').changed).toBe(false);
    expect(pictureWords("A shop window that says 'Open' in the sun").text).toBe('A shop window in the sun');
    expect(pictureWords('A door reading "Tom\'s Bakery" at dawn').text).toBe('A door at dawn');
  });
});

describe('kinds from real requests', () => {
  it('knows a film for a person, and an invitation', () => {
    expect(detectKind('A one minute film for my dad\'s 70th birthday. He was a train driver for 40 years.')).toBe('tribute');
    expect(detectKind('Something for our teacher who retires in June')).toBe('tribute');
    expect(detectKind('An invitation to my daughter\'s 6th birthday party')).toBe('event');
    expect(detectKind('birthday party on Saturday at the park')).toBe('event');
    expect(detectKind('A short story for my kids about a cat')).toBe('story');
  });
  it('ends an explainer with a rest, not a call for a contact', () => {
    expect(planShape({ request: 'Explain how to change a bike tyre in one minute' }).shots.at(-1)!.role).toBe('ending');
  });
});
