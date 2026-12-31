/**
 * The facts the person gave, and the ones no board holds. A pitch deck was drawn from a brief of "$2.4m raised, 14 paying farms"
 * with the $2.4m on no board at all, or only in the reply (31 Dec 2026). Each figure, date, time, contact detail and name in the
 * brief must reach a board; the caller asks the model once for those that do not. Counts of the thing drawn ("5-slide deck") are
 * not facts. Pure.
 */
import type { Design } from '../types';
import { directTextOf, walkVisible } from '../checks/context';
import { factsIn, givenSet, inventedFacts, norm, plainList, type Fact } from './invented';

/** A count of what is drawn, which the person gives to say how many: "5-slide", "3 pages", "4 boards". */
const DRAWN_COUNT = /(?<!\w)\d+\s?-?\s?(?:slides?|pages?|boards?|screens?|sections?|posts?|tiles?|panels?|cards?)(?!\w)/gi;
/** The size and format of the drawing: "1080x1080", "1080 by 1350", "A4", "16:9". */
const DRAWN_SIZE = /(?<!\w)\d{2,5}\s?(?:x|×|by)\s?\d{2,5}(?:\s?px)?(?!\w)|(?<!\w)A[0-6](?!\w)|(?<!\w)\d{1,2}:\d{1,2}(?=\s*(?:ratio|format|landscape|portrait|video))/gi;
/** A sentence that says what to leave out or replace holds nothing that must be drawn. */
const NOT_WANTED = /\b(?:do not|don['’]?t|not|never|no longer|without|leave out|remove|delete|drop|skip|avoid|instead of|rather than|replace|change)\b/i;
/** One capitalised word is a name only after a word that places or names it. Else it opens a sentence, or is a format or a comparison. */
const PLACES_A_NAME = /\b(?:in|at|for|by|with|from|near|called|named|is|are|meet)\s+$/i;
const DAY_OR_MONTH = /^(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day|january|february|march|april|may|june|july|august|september|october|november|december)$/i;
/** A run of capitalised words: a name, a place or a company, as the person wrote it. */
const CAPS_RUN = /(?<![\w'’])[A-Z][\w'’&-]*(?:\s+(?:of|and|&)?\s*[A-Z][\w'’&-]*)*/g;
/** Words that start a sentence or a request, not a name. */
const STARTERS = new Set(['i', 'we', 'our', 'the', 'a', 'an', 'this', 'that', 'it', 'please', 'make', 'use', 'add', 'create', 'design', 'build', 'draft', 'write', 'show', 'include', 'keep', 'let', 'can', 'could', 'would', 'should', 'also', 'and', 'but', 'for', 'with', 'in', 'on', 'at', 'of', 'to', 'by', 'from', 'need', 'needs', 'want', 'wants', 'pitch', 'deck', 'slide', 'slides', 'they', 'you', 'my', 'us', 'there', 'here', 'so', 'if', 'when', 'what', 'who', 'how', 'why']);

export interface BriefFact extends Fact {
  /** The word group the brief gives, as written. */
  shown: string;
}

/** Names in a run of capitalised words, minus any leading sentence starter. */
function namesIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(CAPS_RUN)) {
    const words = m[0].split(/\s+/);
    while (words.length && STARTERS.has(words[0]!.toLowerCase())) words.shift();
    while (words.length && DAY_OR_MONTH.test(words[0]!)) words.shift();
    while (words.length && DAY_OR_MONTH.test(words.at(-1)!)) words.pop();
    if (words.length > 1 || (words.length === 1 && PLACES_A_NAME.test(text.slice(0, m.index)))) out.push(words.join(' '));
  }
  return out;
}

/** Every figure, date, time, contact detail and name the brief gives, each once. A drawn count is left out. */
export function briefFacts(given: string): BriefFact[] {
  const clean = given.split(/(?<=[.!?])\s+|\n+/).filter((sentence) => !NOT_WANTED.test(sentence)).join('\n').replace(DRAWN_SIZE, ' ').replace(DRAWN_COUNT, ' ');
  const out: BriefFact[] = [];
  const seen = new Set<string>();
  for (const fact of factsIn(clean, { plain: true })) {
    const id = `${fact.kind}:${fact.key || fact.norm}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ ...fact, shown: fact.shown });
  }
  for (const name of namesIn(clean)) {
    const n = norm(name);
    if (seen.has(`name:${n}`) || n.length < 3) continue;
    seen.add(`name:${n}`);
    out.push({ kind: 'name', shown: name, key: '', norm: n });
  }
  return out;
}

/** The brief's facts that no board of the design holds. A figure, date or time is held by its key; the rest by their words. */
export function missingBriefFacts(design: Design, given: string): string[] {
  const facts = briefFacts(given);
  if (facts.length === 0) return [];
  const boardText = design.boards.flatMap((board) => [...walkVisible(board.root)].map((visit) => directTextOf(visit.el))).filter(Boolean).join('\n');
  const held = givenSet(boardText);
  return facts.filter((fact) => (fact.key ? !held.keys.has(fact.key) : !held.text.includes(fact.norm))).map((fact) => fact.shown);
}

/**
 * The facts of this turn that no board holds. In a new design that is every fact the person gave. In a later turn it is only what
 * the newest message gives, less what stood on a board before: "change $5 to $6" must not bring the $5 back.
 */
export function factsOwed(before: Design, after: Design, given: string, latest: string): string[] {
  if (before.boards.length === 0) return missingBriefFacts(after, given);
  const notHeldBefore = new Set(missingBriefFacts(before, latest));
  return missingBriefFacts(after, latest).filter((fact) => notHeldBefore.has(fact));
}

/** The claims on the boards that the brief does not hold: the sentences that make them, shown as the claim words. */
export function unsupportedClaims(design: Design, given: string, boardIds?: ReadonlySet<string>): string[] {
  const boards = boardIds ? design.boards.filter((b) => boardIds.has(b.id)) : design.boards;
  const out: string[] = [];
  for (const sample of inventedFacts({ ...design, boards }, given)) {
    for (const fact of sample.facts) if (fact.kind === 'claim' && !out.includes(fact.shown)) out.push(fact.shown);
  }
  return out;
}

/** The person's own sentences that hold these facts. Without them "$2.4m raised" came back as "$2.4m seed round, alongside Brightwell Labs". */
function saidIn(facts: string[], given: string): string {
  const sentences = given.split(/(?<=[.!?])\s+|\n+/).filter((sentence) => facts.some((fact) => norm(sentence).includes(norm(fact))));
  return sentences.length ? ` Keep the meaning they have in the person's words: ${sentences.slice(0, 6).map((sentence) => `"${sentence.trim().slice(0, 300)}"`).join(' ')}` : '';
}

/** The one repair pass: the facts the brief gives that no board holds, the claims it does not back, and one instruction. */
export function factRepairPrompt(facts: string[], claims: string[] = [], given = ''): string {
  const parts: string[] = [];
  if (facts.length) parts.push(`The brief gives these facts, and no board holds them yet: ${plainList(facts)}. Put each one on a board, in a text or figure slot that fits it.${saidIn(facts, given)}`);
  if (claims.length) parts.push(`These claims on the boards are not in the brief: ${plainList(claims)}. Rewrite each sentence that makes one so it says only what the brief supports, or leave that sentence out. Do not invent a figure or a result to replace it.`);
  parts.push('Change nothing else. Do not add other figures. If no slot can hold a fact, say so in one line.');
  return parts.join(' ');
}

/** The reply's line for facts still off the boards, in plain words. Empty when every fact is held. */
export function notHeldLine(facts: string[]): string {
  return facts.length ? `Not on a board yet: ${plainList(facts)}.` : '';
}
