/**
 * Routes a question a goal's turn asks before it reaches the person. Code decides, in this order: a question already decided
 * (the same words, nearly) takes its answer; money, sending, deleting, private words and a real choice between options go to
 * the person; a question about a fault that code has just found in Tic's own files is Tic's to put right; a question the files of the finish line already answer takes the file's line; anything else is decided by Tic
 * inside the finish line, and the goal goes on.
 */

export interface DecidedQuestion { question: string; answer: string }

export type QuestionRoute =
  | { kind: 'person' }
  | { kind: 'decided'; answer: string; why: string }
  | { kind: 'self'; why: string };

export interface RouteInput {
  decided: readonly DecidedQuestion[];
  facts?: { ok: boolean; problems: readonly string[]; quotes: readonly string[] };
}

const STOP = new Set(('a an and be by do does for from in is it its of on or that the this to what which whether with should would could will shall can may '
  + 'i me my we our you your are was were as at not if so than then there here').split(' '));

/** The words that carry a question's subject, lower case, without the small words. */
export function subjectWords(text: string): Set<string> {
  return new Set(text.toLowerCase().split(/[^a-z0-9]+/u).filter((word) => word.length > 1 && !STOP.has(word)));
}

function similar(a: string, b: string): number {
  const x = subjectWords(a);
  const y = subjectWords(b);
  if (!x.size || !y.size) return 0;
  const shared = [...x].filter((word) => y.has(word)).length;
  return shared / new Set([...x, ...y]).size;
}

const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const sameWords = (a: string, b: string) => plain(a) === plain(b);

const SENSITIVE = /\b(send|sends|sending|sent|email|emails|mail|pay|pays|paying|payment|buy|buys|purchase|book|books|booking|delete|deletes|deleting|remove|removes|money|price|cost|bank|account|password|private|approve|approval|permission|share|message|post|publish|charge|refund)\b/iu;
/** A real choice between options: "A or B". */
const CHOICE = /\s+or\s+/iu;

/** "Shall I check it, or would you like to do it yourself?" hands Tic's own work back. It is not a choice between two outcomes. */
const HANDS_BACK = /\bor\b[^?]*\byou\b[^?]*\b(?:yourself|yourselves|by hand|manually)\b/iu;

export function routeQuestion(question: string, input: RouteInput): QuestionRoute {
  // A yes to deleting or sending one thing is not a yes to another: those need the very same words, not nearly the same.
  const sensitive = SENSITIVE.test(question);
  const same = input.decided.find((item) => (sensitive ? sameWords(item.question, question) : similar(item.question, question) >= 0.6));
  if (same) return { kind: 'decided', answer: same.answer, why: 'decided earlier' };
  if (sensitive) return { kind: 'person' };
  if (HANDS_BACK.test(question)) return { kind: 'self', why: 'it is Tic’s own work' };
  const subject = subjectWords(question);
  // "Shall I change the report or the ledgers?" of a difference code has just named: the finish line says which must match which,
  // and the next turn is told what to put right. On 31 Dec 2026 a goal stopped to ask this with nobody there to answer.
  if (input.facts?.problems.some((problem) => [...subject].filter((word) => subjectWords(problem).has(word)).length >= 2)) return { kind: 'self', why: 'the files show what to put right' };
  if (CHOICE.test(question)) return { kind: 'person' };
  const line = input.facts?.ok ? input.facts.quotes.find((quote) => [...subject].filter((word) => subjectWords(quote).has(word)).length >= 2) : undefined;
  if (line) return { kind: 'decided', answer: `The files already say: ${line.trim()}`, why: 'the files answer it' };
  return { kind: 'self', why: 'inside the finish line' };
}
