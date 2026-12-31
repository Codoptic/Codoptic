/**
 * The two title cards a film needs when the planner wrote none: the film's own name over the opening, and the day, time and place
 * the person gave over the last shot of a film that asks the viewer to come or to buy. Every word of the last card is copied from
 * the request, so it can never state a wrong time. Pure.
 */
import type { Draft } from './checks';
import type { Kind } from './shape';

const COMES: ReadonlySet<Kind> = new Set<Kind>(['advert', 'event', 'product', 'social', 'trailer']);
const OPENING_MAX = 44;
const CLOSING_MAX = 70;

const DAY = '(?:mon|tues|wednes|thurs|fri|satur|sun)day';
const MONTH = '(?:january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec)';
const DATE = new RegExp(`\\b(?:${DAY},?\\s+)?\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH}\\b(?:\\s+\\d{4})?|\\b(?:${DAY},?\\s+)?${MONTH}\\s+\\d{1,2}(?:st|nd|rd|th)?\\b(?:,?\\s+\\d{4})?|\\b(?:every\\s+)?${DAY}s?\\b`, 'i');
const CLOCK = '(?:\\d{1,2}(?:[:.]\\d{2})?\\s?(?:am|pm)|\\d{1,2}:\\d{2}|noon|midday|midnight)';
const TIME = new RegExp(`\\b${CLOCK}(?:\\s*(?:to|until|till|-|–)\\s*${CLOCK})?`, 'i');
const PLACE = /\b(?:at|on|in)\s+((?:the\s+)?\p{Lu}[\p{L}'’&-]*(?:\s+(?:\p{Lu}[\p{L}'’&-]*|\d+))*)/gu;
const NOT_A_PLACE = new RegExp(`^(?:the\\s+)?(?:${DAY}|${MONTH})\\b`, 'i');

/** Who the film is for, when the request names them: "an advert for Hill Street Bakery", "a teaser for our school fete" names no one. */
const FOR_WHOM = /\bfor\s+(?:the\s+|our\s+|my\s+)?(\p{Lu}[\p{L}\p{N}'’&-]*(?:\s+(?:(?:of|and|the)\s+)?\p{Lu}[\p{L}\p{N}'’&-]*)*)/u;

/** The day, the time and the place in the request, as written, in that order. */
export function whenAndWhere(request: string): string {
  const place = [...request.matchAll(PLACE)].map((m) => m[1]!.trim()).find((name) => !NOT_A_PLACE.test(name));
  const parts = [DATE.exec(request)?.[0], TIME.exec(request)?.[0], place].filter((part): part is string => Boolean(part));
  while (parts.length > 1 && parts.join(' · ').length > CLOSING_MAX) parts.pop();
  const card = parts.join(' · ');
  return card.length <= CLOSING_MAX ? card.replace(/^\p{Ll}/u, (letter) => letter.toUpperCase()) : '';
}

/** Who, then when and where. The name is left out when the opening already shows it, and a place inside the name is not said twice. */
function closingCard(request: string, opening: string): string {
  const facts = whenAndWhere(request);
  const name = FOR_WHOM.exec(request)?.[1] ?? '';
  if (!name || NOT_A_PLACE.test(name) || opening.toLowerCase().includes(name.toLowerCase())) return facts;
  const card = [name, ...facts.split(' · ').filter((part) => part && !name.toLowerCase().includes(part.toLowerCase()))].join(' · ');
  return card.length <= CLOSING_MAX ? card : facts || name;
}

/** The film's name, cut at its own dash or colon when it is long for a card. */
function openingCard(title: string): string {
  const name = title.trim();
  if (name.length <= OPENING_MAX) return name;
  const head = name.split(/\s+[—–-]\s+|:\s+/)[0]!.trim();
  return head.length <= OPENING_MAX ? head : '';
}

/** A card that names its place in the plan, not anything in the film: "Opening" was drawn over a real film's first shot (31 Dec 2026). "The End" is a card. */
const SLOT_NAME = /^(?:the\s+)?(?:opening|ending|closing|intro(?:duction)?|outro|title(?:\s+card)?|hook|set-?up|middle|resolution|climax|cold open|(?:shot|scene|slot|part)\s*\d+)(?:\s+(?:shot|scene|card|title))?[.:]?$/i;

export function addTitleCards(draft: Draft, request: string): void {
  for (const shot of draft.shots) if (shot.title && SLOT_NAME.test(shot.title.text.trim())) shot.title = null;
  const first = draft.shots[0];
  const last = draft.shots.at(-1);
  if (!first || !last) return;
  const opening = openingCard(draft.title);
  if (!first.title && opening) first.title = { text: opening, place: 'centre' };
  if (last !== first && !last.title && COMES.has(draft.kind as Kind)) {
    const closing = closingCard(request, first.title?.text ?? '');
    if (closing) last.title = { text: closing, place: 'centre' };
  }
}
