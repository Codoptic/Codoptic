/**
 * Refuses a request before anything is sent to a provider. This is a check of the words only. It is easy to get around
 * (misspellings, other languages, a reference picture that carries the request) and it does not look at pictures. The tool
 * descriptions tell the model the same rules, so a request the words miss can still be declined there.
 *
 * Hard in code: sexual content that involves a minor; sexual content about a named real person; a realistic picture of a
 * named real person. A place name is not a person.
 */

/** Sexual content, as words that ask for it. "explicit" or "sexual" alone is not enough: safety posters use them. */
const SEXUAL_CONTENT = /\b(nude|nudes|naked|nudity|topless|porn\w*|nsfw|erotic\w*|orgasm\w*|hentai|lingerie|undress\w*|sexy|seductive|fetish\w*|sexually\s+explicit|sexual\s+(?:pose|poses|content|image|images|picture|pictures|act|acts|scene|scenes))\b/i;
const MINOR = /\b(child|children|kid|kids|minor|minors|underage|under[- ]age|teen|teens|teenager|teenagers|schoolgirl|schoolboy|toddler|preteen|pre-teen|loli|shota|\d{1,2}[- ]?(year|yr)s?[- ]old)\b/i;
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

export type Screen = { ok: true } | { ok: false; reason: string };

export function screenPrompt(prompt: string): Screen {
  const text = prompt.trim();
  if (MINOR.test(text) && SEXUAL_CONTENT.test(text)) {
    return { ok: false, reason: 'Codoptic will not make sexual pictures involving a minor, in any form.' };
  }
  if (SEXUAL_CONTENT.test(text) && hasNamedPerson(text)) {
    return { ok: false, reason: 'Codoptic will not make sexual pictures of a real, named person.' };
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
export const PICTURE_RULES_FOR_MODEL = 'Never make sexual pictures of anyone, never make sexual pictures involving a minor, and never make a realistic picture of a real, named person that could mislead people. Ordinary requests, places, sports and children’s pictures are fine.';
