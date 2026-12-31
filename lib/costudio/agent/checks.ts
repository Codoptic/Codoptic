/**
 * Checks a film's words before they are saved: the narration fits its shot at the voice's rate, every figure, date, name and
 * quote comes from the person's own words (the invented-claims check Codesign uses), no two shots share picture words, the camera
 * moves vary, a title sits only where it helps, and what the person must still say is asked for once. Pure.
 */
import { factsIn, givenSet, isGiven } from '@/lib/codesign/agent/invented';
import type { Kind } from './shape';
import type { Move, ShotTitle } from '../types';
import { pictureWords } from './pictures';
import { claimGiven, claimsIn } from './claims';
import { repeatsIn } from './repeats';
import { isFiction, isNarrated } from './narration';
import { localiseSpelling, spellingFor, wrongSpellings } from './wording';

/** The kinds of film that make claims about a real business. A story may invent what it likes. */
const CLAIM_KINDS: ReadonlyArray<Kind> = ['advert', 'event', 'product'];
/** The facts a story may invent: its people's figures, its dates and times, and what its characters say. Real names, contacts, claims and sources are still checked. */
const INVENTED_IN_STORY: ReadonlySet<string> = new Set(['figure', 'date', 'time', 'quote']);

export interface DraftShot {
  name: string;
  picture: string;
  line: string;
  title: ShotTitle | null;
  seconds: number;
  move: Move;
}
export interface Draft {
  kind: Kind;
  purpose: string;
  audience: string;
  title: string;
  shots: DraftShot[];
}
export interface SlotInfo {
  index: number;
  role: string;
  seconds: number;
  titleAllowed: boolean;
  help: string;
}
export interface CheckResult {
  ok: boolean;
  problems: string[];
  /** Things the person must say before the film can be complete. Asked once, in the reply. */
  gaps: string[];
}
export interface CheckOpts {
  given: string;
  rate: number;
  slots: SlotInfo[];
  /** The film is told by a voice: a repeated line says what to write instead, and no two shots in a row are silent. */
  narrated?: boolean;
}

const DATE = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2}\b|\b\d{1,2}(st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\b|\b\d{1,2}[/.]\d{1,2}([/.]\d{2,4})?\b|\b(mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)[a-z]*\b|\btoday\b|\btomorrow\b|\bsaturday\b|\bsunday\b/i;
const TIME = /\b\d{1,2}(:\d{2})?\s?(am|pm)\b|\b\d{1,2}:\d{2}\b|\b(noon|midnight|morning|evening)\b/i;

/** The words a line has, and the most it may have for a shot of this length at this rate. */
export function wordsFits(line: string, seconds: number, rate: number): { words: number; most: number; seconds: number } {
  const words = line.trim() ? line.trim().split(/\s+/).length : 0;
  return { words, most: Math.floor((seconds * rate) / 60), seconds: Math.round((words / rate) * 600) / 10 };
}

export function checkFilm(draft: Draft, opts: CheckOpts): CheckResult {
  const problems: string[] = [];
  const gaps: string[] = [];
  const given = givenSet(opts.given);
  const shotNo = (i: number) => i + 1;
  const narrated = opts.narrated ?? isNarrated(opts.given, draft.kind);
  const fiction = isFiction(draft.kind);

  draft.shots.forEach((shot, i) => {
    const n = shotNo(i);
    const fit = wordsFits(shot.line, shot.seconds, opts.rate);
    if (shot.line.trim() && fit.seconds > shot.seconds) {
      problems.push(
        `Shot ${n}: the line is ${fit.words} words, about ${fit.seconds.toFixed(1)} seconds at ${opts.rate} words a minute, but the shot is ${shot.seconds} seconds. Shorten the line to ${fit.most} words or fewer.`,
      );
    }
    const texts: Array<{ text: string; name: string }> = [
      { text: shot.line, name: 'the line' },
      ...(shot.title ? [{ text: shot.title.text, name: 'the title' }] : []),
    ];
    for (const { text, name } of texts) {
      for (const fact of factsIn(text)) {
        if (fiction && INVENTED_IN_STORY.has(fact.kind)) continue;
        if (!isGiven(fact, given)) problems.push(`Shot ${n}: "${fact.shown}" in ${name} is not in the person's words. Take it out, or ask for it.`);
      }
    }
    const variant = spellingFor(opts.given);
    for (const { text, name } of [...texts, { text: shot.picture, name: 'the picture' }]) {
      for (const word of wrongSpellings(text, variant)) problems.push(`Shot ${n}: "${word}" in ${name} does not match the person's spelling. Use "${localiseSpelling(word, variant)}".`);
      if (CLAIM_KINDS.includes(draft.kind)) {
        for (const label of claimsIn(text)) if (!claimGiven(label, opts.given)) problems.push(`Shot ${n}: "${label}" in ${name} is a claim the person did not give. Take it out, or ask for it.`);
      }
    }
    const pw = pictureWords(shot.picture);
    if (pw.refused) problems.push(`Shot ${n}: the picture asks for ${pw.refused}, which the picture maker cannot draw. Describe what is seen, with no words, numbers or screens.`);
    else if (pw.changed) problems.push(`Shot ${n}: the picture asks for writing or a sign. Take the words out: "${pw.text}".`);
    const slot = opts.slots[i];
    if (shot.title && slot && !slot.titleAllowed) problems.push(`Shot ${n} has a title. Titles go only on the first and the last shot.`);
  });

  for (let i = 1; i < draft.shots.length; i++) {
    const a = draft.shots[i - 1]!;
    const b = draft.shots[i]!;
    if (a.move === b.move) problems.push(`Shots ${shotNo(i - 1)} and ${shotNo(i)} both move ${b.move}. Change one.`);
  }
  const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  const seenPictures = new Map<string, number>();
  draft.shots.forEach((shot, i) => {
    const key = words(shot.picture);
    if (!key) return;
    const first = seenPictures.get(key);
    if (first !== undefined) problems.push(`Shots ${shotNo(first)} and ${shotNo(i)} have the same picture words. Give each shot its own picture.`);
    else seenPictures.set(key, i);
  });
  // A line or a picture that says what an earlier shot already said is refused, whatever its exact words (repeats.ts).
  for (const { shot, of } of repeatsIn(draft.shots.map((s) => ({ text: s.line, kind: 'line' as const })))) {
    if (!narrated) {
      problems.push(`Shot ${shot} says what shot ${of} already says: "${draft.shots[of - 1]!.line}". Write shot ${shot} again with something new, or leave its line empty.`);
      continue;
    }
    const help = opts.slots[shot - 1]?.help;
    const aim = help ? ` Shot ${shot} is for this: ${help}` : '';
    problems.push(`Shot ${shot} says what shot ${of} already says. Shot ${of} says: "${draft.shots[of - 1]!.line}". Shot ${shot} says: "${draft.shots[shot - 1]!.line}".${aim} Write shot ${shot} a new line in its own words that moves the story on.`);
  }
  if (narrated) {
    // A told film may go silent for one shot at a time, never for two in a row (narration.ts).
    draft.shots.forEach((shot, i) => {
      if (i > 0 && !shot.line.trim() && !draft.shots[i - 1]!.line.trim()) problems.push(`Shots ${shotNo(i - 1)} and ${shotNo(i)} have no line. This film is told by a storyteller: give one of them a line, so no two shots in a row are silent.`);
    });
  }
  for (const { shot, of } of repeatsIn(draft.shots.map((s) => ({ text: s.picture, kind: 'picture' as const })))) {
    if (words(draft.shots[shot - 1]!.picture) !== words(draft.shots[of - 1]!.picture)) problems.push(`Shot ${shot} shows what shot ${of} already shows: "${draft.shots[of - 1]!.picture}". Give shot ${shot} a different picture.`);
  }
  const moves = new Set(draft.shots.map((s) => s.move));
  if (draft.shots.length >= 4 && moves.size < 3) problems.push('Use at least three different camera moves across the film.');

  if (draft.kind === 'event' && !(DATE.test(opts.given) && TIME.test(opts.given))) gaps.push('When is the event? Say the day and the time.');
  return { ok: problems.length === 0, problems, gaps };
}
