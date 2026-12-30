/**
 * Reads the schedule a person states in their own words, in code, so it is not left to a model. It knows the forms an
 * agent file stores (every N minutes or hours, daily, weekdays, weekly on named days, once), accepts common typos, reads
 * day-month dates the Australian way, and says the schedule back in one plain line for the person to confirm.
 */

export interface ReadSchedule {
  /** The start as the agent file stores it, e.g. "daily 07:30". */
  start: string;
  /** The same schedule in plain words, for the person to confirm, e.g. "Every day at 7:30 am". */
  words: string;
}

const MIN_MINUTES = 5;
const DAYS: Array<[string, RegExp]> = [
  ['mon', /\bm[oa]n(?:d[ay]*s?)?\b/i],
  ['tue', /\btu(?:e|es|s|sday|esday|rs?)?\b|\btues?(?:day)?s?\b/i],
  ['wed', /\bwe?d(?:s|nesday|nesdays?)?\b|\bwed(?:s|nesday)?s?\b/i],
  ['thu', /\bth(?:u|urs?|ursday|ursdays?|u)?s?\b|\bthu?rs?(?:day)?s?\b/i],
  ['fri', /\bfr[iy](?:day)?s?\b/i],
  ['sat', /\bsat(?:urday)?s?\b/i],
  ['sun', /\bsun(?:day)?s?\b/i],
];
const DAY_NAME: Record<string, string> = { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday' };
const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const MONTH_NAME = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const pad = (n: number): string => String(n).padStart(2, '0');
/** every, with the usual typos (every, evry, everry); each. */
const EVERY = String.raw`\b(?:ev(?:e)?r+y|each)\b`;

/** A clock time as the person wrote it: 9am, 9:30 pm, 9.15am, 21:00. Hours 1 to 6 with no am or pm are read as pm. */
function timeIn(text: string): { hhmm: string; words: string } | null {
  const match = /\b(\d{1,2})(?:[:.](\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?(?![\d])/i.exec(text);
  if (!match) return null;
  let hour = Number(match[1]);
  const minute = match[2] ? Number(match[2]) : 0;
  const marker = match[3]?.toLowerCase().replace(/\./g, '');
  if (minute > 59 || hour > 23 || (marker && hour > 12)) return null;
  if (marker === 'pm' && hour < 12) hour += 12;
  if (marker === 'am' && hour === 12) hour = 0;
  // With no am or pm: a morning reads as am, an evening or night as pm, and otherwise hours 1 to 6 are read as pm.
  if (!marker && hour >= 1 && hour <= 6 && !/\bmorning/i.test(text)) hour += 12;
  if (!marker && /\b(?:evening|night)\b/i.test(text) && hour >= 1 && hour <= 11) hour += 12;
  const hhmm = `${pad(hour)}:${pad(minute)}`;
  const shown = `${hour % 12 === 0 ? 12 : hour % 12}:${pad(minute)} ${hour < 12 ? 'am' : 'pm'}`;
  return { hhmm, words: shown };
}

/** A time for a named part of the day, when the person gave no time. */
const PART_OF_DAY: Array<[RegExp, string]> = [
  [/\b(?:each|every|evry|ever y|every)\s+morning\b|\bmornings?\b/i, '07:00'],
  [/\b(?:each|every|evry)\s+evening\b|\bevenings?\b/i, '18:00'],
  [/\b(?:each|every|evry)\s+night\b|\bnights?\b/i, '21:00'],
];

function everyMinutes(text: string): ReadSchedule | null {
  const match = new RegExp(String.raw`${EVERY}\s+(\d{1,4})\s*(?:min(?:ute)?s?|mins?|minuts?|mintues?|mnutes?)\b`, 'i').exec(text);
  if (!match) return null;
  const asked = Number(match[1]);
  if (asked < 1) return null;
  const minutes = Math.max(MIN_MINUTES, asked);
  const words = minutes === asked ? `Every ${minutes} minutes` : `Every ${minutes} minutes (the shortest the scheduler runs)`;
  return { start: `every ${minutes} minutes`, words };
}

function everyHours(text: string): ReadSchedule | null {
  const match = new RegExp(String.raw`${EVERY}\s+(\d{1,3})\s*(?:hours?|hrs?|hour)\b`, 'i').exec(text) ?? (/\bhourly\b|\bevery hour\b|\beach hour\b/i.test(text) ? [null, '1'] : null);
  if (!match) return null;
  const hours = Number(match[1]);
  if (hours < 1) return null;
  return { start: `every ${hours} hours`, words: hours === 1 ? 'Every hour' : `Every ${hours} hours` };
}

function onceOn(text: string, now: Date): ReadSchedule | null {
  if (!/\bonce\b|\bon the\b|\bon \d/i.test(text)) return null;
  // Day-month, the Australian way: 3/2 is 3 February. The date is taken out before the time is read, so its numbers are not a time.
  let day: number | null = null;
  let month: number | null = null;
  let year: number | null = null;
  const numeric = /\b(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?\b/.exec(text);
  let dateText = numeric?.[0] ?? '';
  if (numeric) {
    day = Number(numeric[1]);
    month = Number(numeric[2]);
    year = numeric[3] ? Number(numeric[3]) : null;
  } else {
    const named = /\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?([a-z]{3})[a-z]*\.?(?:\s+(\d{4}))?\b/i.exec(text) ?? /\b([a-z]{3})[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b(?:\s+(\d{4}))?/i.exec(text);
    if (named) {
      dateText = named[0];
      const dayFirst = /^\d/.test(named[1] ?? '');
      day = Number(dayFirst ? named[1] : named[2]);
      const monthWord = (dayFirst ? named[2] : named[1]) ?? '';
      month = MONTHS[monthWord.slice(0, 3).toLowerCase()] ?? null;
      year = named[3] ? Number(named[3]) : null;
    }
  }
  const time = timeIn(text.replace(dateText, ' '));
  if (!time || !day || !month || day > 31) return null;
  let yearNow = year ?? now.getFullYear();
  if (year === null) {
    const candidate = new Date(yearNow, month - 1, day, Number(time.hhmm.slice(0, 2)), Number(time.hhmm.slice(3)));
    if (candidate.getTime() < now.getTime()) yearNow += 1;
  }
  const iso = `${yearNow}-${pad(month)}-${pad(day)}T${time.hhmm}`;
  return { start: `once ${iso}`, words: `Once on ${day} ${MONTH_NAME[month - 1]} ${yearNow} at ${time.words}` };
}

function dayList(text: string): string[] | null {
  const found: string[] = [];
  for (const [code, pattern] of DAYS) if (pattern.test(text)) found.push(code);
  return found.length ? found : null;
}

function weekdaysWords(text: string): boolean {
  return /\bweek ?days?\b|\bmon(?:day)?s?\s*(?:to|-|through|till|until)\s*fri(?:day)?s?\b|\bevery weekday\b/i.test(text);
}

/**
 * The schedule the words name, or null when they name none. Minutes and hours are checked first, then once, then the
 * named days, then the part of the day and daily. A time is taken from the words wherever it is given.
 */
export function readSchedule(text: string, now = new Date()): ReadSchedule | null {
  const said = text.replace(/\s+/g, ' ').trim();
  if (!said) return null;
  const minutes = everyMinutes(said);
  if (minutes) return minutes;
  const hours = everyHours(said);
  if (hours) return hours;
  const once = onceOn(said, now);
  if (once) return once;
  const time = timeIn(said);
  const wantsDaily = /\b(?:daily|dayly|every day|evry day|each day|everyday|each morning|every morning|every evening|each evening|every night|each night)\b/i.test(said);
  if (weekdaysWords(said) && time) return { start: `weekdays ${time.hhmm}`, words: `Every weekday at ${time.words}` };
  if (weekdaysWords(said) && !time) return null;
  const days = /\b(?:every|each|on|weekly)\b/i.test(said) ? dayList(said) : null;
  if (days && time) {
    const names = days.map((code) => DAY_NAME[code]);
    const listed = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
    return { start: `weekly ${days.join(',')} ${time.hhmm}`, words: `Every ${listed} at ${time.words}` };
  }
  if (wantsDaily) {
    if (time) return { start: `daily ${time.hhmm}`, words: `Every day at ${time.words}` };
    for (const [pattern, hhmm] of PART_OF_DAY) {
      if (pattern.test(said)) {
        const part = timeIn(`${hhmm}`);
        return { start: `daily ${hhmm}`, words: `Every day at ${part?.words ?? hhmm} (the default ${hhmm < '12' ? 'morning' : hhmm < '18' ? 'afternoon' : hhmm < '20' ? 'evening' : 'night'} time; say another time if you want one)` };
      }
    }
    return null;
  }
  return null;
}
