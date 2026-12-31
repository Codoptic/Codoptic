/**
 * The time of day and the season of a film, read from words the person gave ("each night", "at dawn", "in winter"). A shot's
 * own words win over the film's. Nothing is invented: a film with no time in its request, and a shot with none of its own, get no
 * light line. Interior shots get the light that fits a room. Pure.
 */

export type TimeOfDay = 'dawn' | 'morning' | 'day' | 'dusk' | 'night';
export type Season = 'winter' | 'spring' | 'summer' | 'autumn';
export interface FilmTime {
  time: TimeOfDay | null;
  season: Season | null;
}

const TIMES: Array<[TimeOfDay, RegExp]> = [
  ['night', /\b(nights?|nightly|nightfall|tonight|midnight|bedtime|after dark|moonlit|moonlight|at night)\b/i],
  ['dawn', /\b(dawn|daybreak|sunrise|first light|before sunrise)\b/i],
  ['dusk', /\b(dusk|sunset|sundown|twilight|evening|gloaming)\b/i],
  ['morning', /\b(mornings?|breakfast)\b/i],
  ['day', /\b(noon|midday|afternoon|daytime|daylight|sunny)\b/i],
];

const SEASONS: Array<[Season, RegExp]> = [
  ['winter', /\bwinters?\b/i],
  ['spring', /\b(?:in|this|last|next|each|every|early|late|of) spring\b|\bspring(?:time| (?:day|morning|evening|garden|rain|flowers?|blossom|sun|light))\b/i],
  ['summer', /\bsummers?\b/i],
  ['autumn', /\b(autumns?|in the fall|fall season)\b/i],
];

/** Rooms and places under a roof: their light is lamp or stove light, not the sky. */
const INDOORS = /\b(room|kitchen|inside|indoors?|stove|hearth|fireplace|cabin|hall|parlou?r|bedroom|counter)\b/i;

const SENTENCE: Record<TimeOfDay, { outdoors: string; indoors: string }> = {
  night: { outdoors: 'It is night, the sky dark and the scene lit only by the moon and a few lamps', indoors: 'It is night outside, dark in the room, the only light warm lamplight and the glow of the stove' },
  dawn: { outdoors: 'It is dawn, the light pale and low', indoors: 'It is dawn, the room filling with pale grey light' },
  dusk: { outdoors: 'It is dusk, the light low and warm', indoors: 'It is dusk, the room lit by a warm glow' },
  morning: { outdoors: 'It is morning, the light soft and clear', indoors: 'It is morning, the room lit by soft daylight from a window' },
  day: { outdoors: 'It is daytime, in clear light', indoors: 'It is daytime, the room lit by daylight' },
};

/** The first time of day the words name, or null. */
export function timeOfDayIn(text: string): TimeOfDay | null {
  return TIMES.find(([, re]) => re.test(text))?.[0] ?? null;
}

/** The first season the words name, or null. */
export function seasonIn(text: string): Season | null {
  return SEASONS.find(([, re]) => re.test(text))?.[0] ?? null;
}

/** The time and season a film's request gives. Nothing when the request does not say. */
export function filmTimeFrom(request: string): FilmTime {
  return { time: timeOfDayIn(request), season: seasonIn(request) };
}

/**
 * The light and time sentence for one shot: its own words first, then the film's. Empty when neither gives a time, so nothing is
 * invented. Interior words get the light of a room.
 */
export function lightLine(shotWords: string, film: FilmTime): string {
  const time = timeOfDayIn(shotWords) ?? film.time;
  const season = seasonIn(shotWords) ?? film.season;
  const parts: string[] = [];
  if (time) parts.push(SENTENCE[time][INDOORS.test(shotWords) ? 'indoors' : 'outdoors']);
  if (season) parts.push(`It is ${season}`);
  return parts.join('. ');
}
