/**
 * Refuses a request before anything is sent to a provider. This is a simple check of the words, and it is easy to get
 * around (misspellings, other languages, a reference picture that carries the request). It does not look at pictures.
 */
const SEXUAL = /\b(nude|nudes|naked|nudity|topless|porn\w*|nsfw|sexual\w*|sex\s*(scene|act|tape)|erotic\w*|explicit|orgasm|hentai|lingerie|undress\w*|strip(ped|ping)?\s+(her|him|them))\b/i;
const MINOR = /\b(child|children|kid|kids|minor|minors|underage|under[- ]age|teen|teenager|teens|schoolgirl|schoolboy|toddler|preteen|pre-teen|loli|shota|\d{1,2}[- ]?(year|yr)s?[- ]old|(aged?|age)\s?(1[0-7]|[1-9]))\b/i;
const REALISTIC = /\b(photo|photograph|photoreal\w*|realistic|real\s+person|deepfake|portrait\s+of|headshot|passport|id\s+photo|selfie)\b/i;
/** Two capitalised words in a row, such as "Jane Smith", read as a named person. */
const NAMED = /\b[A-Z][a-z]{1,}\s+[A-Z][a-z]{1,}\b/;

export type Screen = { ok: true } | { ok: false; reason: string };

export function screenPrompt(prompt: string): Screen {
  const text = prompt.trim();
  if (MINOR.test(text) && (SEXUAL.test(text) || /\bsexy|seductive|provocative|fetish\b/i.test(text))) {
    return { ok: false, reason: 'Codoptic will not make sexual pictures involving a minor, in any form.' };
  }
  if (SEXUAL.test(text) && NAMED.test(text)) {
    return { ok: false, reason: 'Codoptic will not make sexual pictures of a real, named person.' };
  }
  if (REALISTIC.test(text) && NAMED.test(text)) {
    return { ok: false, reason: 'Codoptic will not make a realistic picture of a named real person, because it could mislead people.' };
  }
  return { ok: true };
}

/** Text a provider sent back as a refusal, shortened and with line breaks flattened, for showing to the person. */
export function providerRefusalText(message: string): string {
  const reason = message.replace(/\s+/g, ' ').trim().slice(0, 300).replace(/[.!?\s]+$/, '');
  return `The provider refused this picture: ${reason || 'no reason given'}.`;
}
