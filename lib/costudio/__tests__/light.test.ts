import { describe, expect, it } from 'vitest';
import { filmTimeFrom, lightLine, seasonIn, timeOfDayIn } from '../light';

describe('timeOfDayIn', () => {
  it('reads night, dawn, dusk, morning and day from the words', () => {
    expect(timeOfDayIn('a boat goes out each night for the supply')).toBe('night');
    expect(timeOfDayIn('Tonight, fresh fish.')).toBe('night');
    expect(timeOfDayIn('the bakery at dawn')).toBe('dawn');
    expect(timeOfDayIn('sunset over the bay')).toBe('dusk');
    expect(timeOfDayIn('golden morning light')).toBe('morning');
    expect(timeOfDayIn('the harbour at noon')).toBe('day');
  });

  it('is null when the words name no time, and does not read nightmare as night', () => {
    expect(timeOfDayIn('a cat on a windowsill')).toBeNull();
    expect(timeOfDayIn('a nightmare of gulls')).toBeNull();
  });
});

describe('seasonIn', () => {
  it('reads the season, and is null when none is named', () => {
    expect(seasonIn('a winter storm')).toBe('winter');
    expect(seasonIn('in the fall, leaves')).toBe('autumn');
    expect(seasonIn('a cat on a sill')).toBeNull();
  });
});

describe('filmTimeFrom and lightLine', () => {
  it('gives every shot of a night film the night, with lamplight indoors and the moon outdoors', () => {
    const film = filmTimeFrom("Make a 30 second film about a keeper's cat who waits each night for the supply boat.");
    expect(film.time).toBe('night');
    expect(lightLine('the cat on the windowsill, tail flicking', film)).toMatch(/^It is night, the sky dark/);
    expect(lightLine('the cat asleep on the warm stone floor of the lantern room', film)).toMatch(/^It is night outside, dark in the room, the only light warm lamplight/);
  });

  it("lets a shot's own time win over the film's", () => {
    const film = filmTimeFrom('a bakery film, each night');
    expect(lightLine('the bread cooling at dawn', film)).toMatch(/^It is dawn/);
  });

  it('gives no time when neither the film nor the shot names one', () => {
    expect(lightLine('a cat on a windowsill', filmTimeFrom('a film about a cat'))).toBe('');
  });

  it('adds the season when one is named', () => {
    expect(lightLine('a boat in winter', filmTimeFrom(''))).toBe('It is winter');
  });
});

describe('words that only look like a season or a room', () => {
  it('does not read a jump or a mattress as spring', () => {
    expect(seasonIn('The cat springs onto the wall')).toBeNull();
    expect(seasonIn('A bed with old springs')).toBeNull();
    expect(seasonIn('The garden in spring')).toBe('spring');
  });

  it('keeps a lamp on a pier out of doors', () => {
    expect(lightLine('A single lamp at the end of the pier', { time: 'night', season: null })).toContain('moon');
  });
});
