/**
 * What make_document says about claims the run was never given: "We have a proven track record", "Enclosed: a budget summary".
 * The figure check (figureGate.ts) covers numbers; this one asks the run's own model, as Codesign does for a design
 * (codesign/agent/claim-check.ts). It only points: the model names the words, and code keeps them when they stand in a line
 * and not in what the run was given. Off when the person asked for samples, or when what the run was given is too long to
 * show the model whole (a cut source would make true claims look invented). Never refuses a file. Pure apart from the model.
 */
import { checkClaims } from '@/lib/codesign/agent/claim-check';
import type { TurnStream } from '@/lib/codesign/agent/loop';
import { norm } from '@/lib/codesign/agent/invented';
import { asksForSamples } from './figureGate';
import type { GivenWords } from './givenFigures';

const MIN_WORDS = 3;
const MAX_LINES = 80;
/** The most of what the run was given that the model is shown. Longer than this, nothing is checked. */
const MAX_GIVEN = 40_000;

/**
 * Keys whose text is a name, an address, a greeting, a sign-off, a date, a layout or a setting, never a claim about the subject.
 * Matched by key, so it reads the same for a recipe's fields and for a document model's blocks.
 */
const SKIP_KEYS = new Set([
  'type', 'kind', 'theme', 'path', 'alt', 'src', 'image', 'id', 'recipe', 'format', 'mime', 'layout', 'orientation', 'align', 'style', 'color', 'font', 'role', 'formula', 'newPage', 'exactPages', 'sheet', 'columns', 'categories',
  'from', 'to', 'greeting', 'closing', 'signature', 'name', 'address', 'contact', 'place', 'attendees', 'owner', 'by', 'number', 'date', 'dueDate', 'validUntil', 'value',
]);

/** Every string in the document, with the keys that name it skipped. Arrays and nested objects are read in order. */
function textsOf(value: unknown, key = '', out: string[] = []): string[] {
  if (typeof value === 'string') {
    if (!SKIP_KEYS.has(key)) out.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) textsOf(item, key, out);
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) if (!SKIP_KEYS.has(k)) textsOf(v, k, out);
  }
  return out;
}

/**
 * The lines worth checking: three or more words that the run was not given (its own words, or what it read), each once, at most 80.
 * `document` is a document model or a recipe's fields.
 */
export function claimLines(document: unknown, given: GivenWords): string[] {
  const said = norm(given.all);
  const out = new Set<string>();
  for (const raw of textsOf(document)) {
    if (out.size >= MAX_LINES) break;
    const text = raw.replace(/\s+/g, ' ').trim();
    if (text.split(' ').length >= MIN_WORDS && !said.includes(norm(text).replace(/[.!?]+$/, ''))) out.add(text);
  }
  return [...out];
}

/**
 * The claims in a document that the run was not given, as the words that make them. Empty when the person asked for samples,
 * when what the run was given is longer than 40,000 characters, or when the check fails or is stopped: a file is never held for it.
 */
export async function claimsNotGiven(document: unknown, given: GivenWords, ask: TurnStream, signal?: AbortSignal): Promise<string[]> {
  if (asksForSamples(given.person) || given.all.length > MAX_GIVEN || signal?.aborted) return [];
  const lines = claimLines(document, given);
  return checkClaims(lines, given.all, ask, signal, { noun: 'document', maxGiven: MAX_GIVEN });
}
