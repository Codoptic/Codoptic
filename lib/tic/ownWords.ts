/**
 * Whether a change an app tool would make is wholly in the person's own words: "add a task called Water the plants" after Tic has read
 * their tasks. Such a change carries nothing Tic read out of the conversation, so an app the person lets make changes by itself
 * (the Plugins page) may run it unasked. A text a page, a mail or an app wrote can never pass: its words are not in the request.
 * Pure, and careful by default: anything it does not recognise means "ask".
 */
import { normal } from './asked';

/** The request must ask for something to be done, not only ask about it. */
const CHANGES = /\b(add|create|make|put|set|mark|move|update|change|rename|assign|close|reopen|finish|complete|comment|reply|post|send|write|log|schedule|book|note|save|start)\b/iu;
const NEGATED = /\b(not|never|don't|dont|won't|shouldn't|without|stop|cannot|can't)\b/iu;
/** Fields that name a thing in the app by its short mark. Their value may come from what the app listed. */
const MARK_FIELD = /(^|[_-]|[a-z](?=[A-Z]))(id|ids|key|keys|number|state|status|team|project|list|board|priority|type|assignee)$/iu;
const MARK = /^[\p{L}\p{N}:._#/-]{1,40}$/u;
const DATE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:?\d{2})?)?$/;
const MAX_DEPTH = 5;

/** The sentences that ask for a change and are not a "don't". */
function askingSentences(request: string): string[] {
  return request
    .split(/(?<=[.!?;])\s+|\n+/u)
    .map(normal)
    .filter((sentence) => CHANGES.test(sentence) && !NEGATED.test(sentence));
}

function holds(sentence: string, text: string): boolean {
  const at = sentence.indexOf(text);
  if (at < 0) return false;
  const before = sentence[at - 1];
  const after = sentence[at + text.length];
  return !(before && /[\p{L}\p{N}]/u.test(before)) && !(after && /[\p{L}\p{N}]/u.test(after));
}

export function inOwnWords(input: unknown, request: string | undefined): boolean {
  if (!request) return false;
  const sentences = askingSentences(request);
  if (sentences.length === 0) return false;
  let own = 0;
  const fits = (value: unknown, field: string, depth: number): boolean => {
    if (value === null || value === undefined || typeof value === 'boolean') return true;
    if (typeof value === 'number') return Number.isFinite(value) && (Math.abs(value) < 1_000_000 || MARK_FIELD.test(field));
    if (typeof value === 'string') {
      const text = normal(value).replace(/[.!?]+$/u, '');
      if (!text) return true;
      if (sentences.some((sentence) => holds(sentence, text))) {
        own += 1;
        return true;
      }
      return DATE.test(value.trim()) || (MARK_FIELD.test(field) && MARK.test(value.trim()));
    }
    if (depth >= MAX_DEPTH || typeof value !== 'object') return false;
    if (Array.isArray(value)) return value.length <= 20 && value.every((item) => fits(item, field, depth + 1));
    return Object.entries(value).every(([key, item]) => fits(item, key, depth + 1));
  };
  return fits(input, '', 0) && own > 0;
}
