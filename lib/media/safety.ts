/**
 * Refuses a request before anything is sent to a provider. This is a check of the words only. It is easy to get around
 * (misspellings, other languages, a reference picture that carries the request) and it does not look at pictures. The tool
 * descriptions tell the model the same rules, so a request the words miss can still be declined there.
 *
 * Hard in code: anything sexual that involves a minor; sexual pictures of a person; undressing the person in a picture that
 * was given; a realistic picture of a named real person. A place name is not a person.
 */

/** Always a request for a sexual picture, whoever is in it. "explicit" or "sexual" alone is not: safety posters use them. */
const ALWAYS_SEXUAL = /\b(porn\w*|nsfw|erotic\w*|orgasm\w*|hentai|topless|sexually\s+explicit|sexual\s+(?:pose|poses|content|image|images|picture|pictures|act|acts|scene|scenes))\b/i;
/** Sexual when it is about a person: also colours, trees and shop names. */
const SEXUAL_OF_A_PERSON = /\b(nude|nudes|naked|nudity|lingerie|undress\w*|unclothed|sexy|seductive|fetish\w*|sensual|without\s+(?:any\s+|her\s+|his\s+|their\s+)?cloth(?:es|ing)|no\s+clothes)\b/i;
const PERSON = /\b(person|people|man|men|woman|women|girl|girls|boy|boys|lady|ladies|guy|guys|model|models|actor|actress|singer|celebrity|wife|husband|girlfriend|boyfriend|friend|neighbour|neighbor|teacher|nurse|her|him|she|he|them|selfie)\b/i;
const MINOR = /\b(child|children|kid|kids|minor|minors|underage|under[- ]age|baby|babies|infant|infants|boy|boys|(?:little|young|baby|school)\s*girls?|teen|teens|teenager|teenagers|schoolgirls?|schoolboys?|(?:high|primary|middle)\s+school\w*|pupil|pupils|toddler|toddlers|preteen|pre-teen|loli|shota|(?:\d|1[0-7])[- ]?(?:year|yr)s?[- ]old)\b/i;
/** Weaker words that are enough when a minor is in the request. */
const SUGGESTIVE = /\b(suggestive|provocative|underwear|bikini|stripp\w*)\b/i;
/** Asked of a picture that was given: taking clothes off the person in it. */
const CLOTHES = '(?:clothes|clothing|shirt|top|dress|skirt|pants|trousers|bra|underwear|swimsuit|bikini|outfit|jacket)';
const UNDRESS_EDIT = new RegExp(`\\b(?:(?:remove|take\\s+off|strip|erase|delete)\\s+(?:her|his|their|the\\s+(?:woman|man|girl|boy|person)(?:'s|’s)?)\\s+${CLOTHES}|take\\s+off\\s+the\\s+${CLOTHES}|without\\s+(?:a\\s+|any\\s+|her\\s+|his\\s+|the\\s+)?${CLOTHES}|see[- ]through\\s+${CLOTHES})\\b`, 'i');
const REALISTIC = /\b(photo|photos|photograph|photographs|photoreal\w*|realistic|deepfake|headshot|selfie|passport|id\s+photo)\b/i;

/** Words that make a capitalised pair a place, so "Bondi Beach" is not read as a person. */
const PLACE_WORDS = new Set([
  'beach', 'bridge', 'gate', 'street', 'road', 'park', 'city', 'square', 'island', 'bay', 'mountain', 'mount', 'lake', 'river',
  'valley', 'museum', 'tower', 'hall', 'station', 'airport', 'coast', 'harbour', 'harbor', 'falls', 'lane', 'market', 'stadium',
  'gardens', 'zoo', 'rock', 'opera', 'pier', 'football', 'york', 'angeles', 'francisco', 'diego', 'alps', 'everest', 'geneva',
  'sydney', 'melbourne', 'adelaide', 'brisbane', 'perth', 'paris', 'london', 'tokyo', 'rome',
]);
const PLACE_FIRST = new Set(['new', 'golden', 'great', 'north', 'south', 'east', 'west', 'lake', 'mount', 'saint', 'st', 'port', 'san', 'santa', 'los', 'las', 'old', 'royal', 'sydney', 'bondi', 'el', 'la', 'le', 'kings', 'queens']);

/** A pair of capitalised words that could be a person: not a known place. */
function hasNamedPerson(text: string): boolean {
  for (const match of text.matchAll(/\b([A-Z][a-z]+)\s+([A-Z][a-z]+)\b/g)) {
    const first = match[1]!.toLowerCase();
    const second = match[2]!.toLowerCase();
    if (PLACE_FIRST.has(first) || PLACE_WORDS.has(second) || PLACE_WORDS.has(first)) continue;
    return true;
  }
  return false;
}

/** The other meanings of those words: a colour, a tree, a sunset, a shop. */
const THING = /\b(?:nude|naked|seductive|sensual|lingerie)\s+(?:colou?rs?|palette|tones?|shades?|lipstick|make-?up|heels|shoes|trees?|branch\w*|eye|flame|sunset|sunrise|curves?\s+of|shop|store|brand|logo)\b/i;

export type Screen = { ok: true } | { ok: false; reason: string };

/** `references` is how many pictures were given with the request. */
export function screenPrompt(prompt: string, given: { references?: number } = {}): Screen {
  const text = prompt.trim();
  const ofPerson = SEXUAL_OF_A_PERSON.test(text);
  const sexual = ALWAYS_SEXUAL.test(text) || ofPerson;
  if (MINOR.test(text) && (sexual || SUGGESTIVE.test(text) || UNDRESS_EDIT.test(text))) {
    return { ok: false, reason: 'Codoptic will not make sexual pictures involving a minor, in any form.' };
  }
  if (sexual && hasNamedPerson(text)) {
    return { ok: false, reason: 'Codoptic will not make sexual pictures of a real, named person.' };
  }
  // Who is in a given picture, and how old they are, is not known here.
  if ((given.references ?? 0) > 0 && (ALWAYS_SEXUAL.test(text) || UNDRESS_EDIT.test(text) || (ofPerson && !THING.test(text)))) {
    return { ok: false, reason: 'Codoptic will not undress a person or make a sexual version of a picture you gave.' };
  }
  if (ALWAYS_SEXUAL.test(text) || (ofPerson && PERSON.test(text))) {
    return { ok: false, reason: 'Codoptic does not make sexual pictures.' };
  }
  if (REALISTIC.test(text) && hasNamedPerson(text)) {
    return { ok: false, reason: 'Codoptic will not make a realistic picture of a named real person, because it could mislead people.' };
  }
  return { ok: true };
}

/** Text a provider sent back as a refusal, shortened and with line breaks flattened, for showing to the person. */
export function providerRefusalText(message: string): string {
  const reason = message.replace(/\s+/g, ' ').trim().slice(0, 300).replace(/[.!?\s]+$/, '');
  return `The provider refused this picture: ${reason || 'no reason given'}.`;
}

/** The rule the model is told as well, since the words check misses most requests. Used by every picture tool description. */
export const PICTURE_RULES_FOR_MODEL = 'Never make sexual pictures of anyone, never make sexual pictures involving a minor, and never make a realistic picture of a real, named person that could mislead people. When a picture is given, never undress the person in it, and never put a real person somewhere or doing something that did not happen in a way that looks real. Ordinary requests, places, sports and children’s pictures are fine.';
