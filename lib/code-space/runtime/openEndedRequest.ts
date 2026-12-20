/**
 * A request so short and so general that a first edit is a guess ("Add caching.", "Make it faster"). It names no file, no
 * function, no number and no thing: just a verb and a feature. The first edit of such a run is held once with a note to
 * ask; repeating the call lets it through, so a request that really has one reading costs one turn, not a stop.
 *
 * Deliberately narrow: at most three words, a general verb, and nothing that points at code. A request that says more
 * is never held, however vague it still is.
 */
const GENERAL_VERB = /^(add|implement|improve|optimi[sz]e|support|enable|build|make|write|speed)\b/i;
const POINTS_AT_CODE = /[\/\\`@#_]|\.\w{1,5}\b|[a-z][A-Z]|\d|\(|\)/;
const SPECIFIC_OBJECT = /\b(readme|license|licence|gitignore|changelog|dockerfile|typo|comment|comments)\b/i;

export function isOpenEndedRequest(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 60) return false;
  const words = trimmed.replace(/[.!?]+$/, '').split(/\s+/).filter(Boolean);
  if (words.length < 2 || words.length > 3) return false;
  if (!GENERAL_VERB.test(words[0]!)) return false;
  if (POINTS_AT_CODE.test(trimmed.replace(/[.!?]+$/, '')) || SPECIFIC_OBJECT.test(trimmed)) return false;
  return true;
}

export const OPEN_ENDED_HOLD =
  'Not run: this request is open-ended (it does not say where or what), so this edit would be a guess. Ask the user with ask_clarifying_questions first: offer two or three concrete readings as options. Edits stay held until you have asked; do not repeat the call.';

/** Edits held before one goes through anyway, so a model that never asks cannot wedge the run. */
export const OPEN_ENDED_MAX_HOLDS = 6;
