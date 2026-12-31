/**
 * Asks the model which lines of a design state something about the person's own subject that the person never said. A word list
 * cannot do this: one written from a farming brief caught 10 of 20 unseen claims. The model gives every line a verdict: asked only
 * for a list of claims, a real model answered "none" nine times out of nine on pages full of them (31 Dec 2026). Code keeps the
 * claiming words when they stand in that line, else the line itself. A check that fails or takes too long finds nothing, and
 * never stops the turn.
 */
import type { ChatMessage, ToolCall, ToolSpec as ProviderToolSpec } from '@/lib/agent/providers/types';
import { directTextOf, walkVisible } from '../checks/context';
import type { Design } from '../types';
import { norm } from './invented';
import type { TurnStream } from './loop';

const LIMIT_MS = 25_000;
const MAX_LINES = 80;
/** Shorter words are headings and labels ("The team", "Get started"), which state nothing. */
const MIN_WORDS = 3;

const TOOL: ProviderToolSpec = {
  name: 'report_claims',
  description: 'Give one verdict for every line, in order, with none left out.',
  inputSchema: {
    type: 'object',
    properties: {
      verdicts: {
        type: 'array',
        items: {
          type: 'object',
          properties: { line: { type: 'integer' }, verdict: { type: 'string', enum: ['said', 'general', 'new'] }, words: { type: 'string', description: 'For "new" only: the words that make the claim, copied exactly from that line.' } },
          required: ['line', 'verdict'],
        },
      },
    },
    required: ['verdicts'],
  },
};

const rulesFor = (noun: string) => [
  `You check the words of a ${noun} against what the person said, before the person shows it to others.`,
  'Give every line one verdict:',
  '"said": the person\'s words say it or clearly mean it, in any wording.',
  '"general": it states nothing specific about their subject: a heading, an invitation, a question, a wish, a request, a general remark about the world, or a plain description that promises nothing.',
  '"new": it states something specific about the person\'s own product, company, people, partners, customers, plans or event that their words do not say: a feature, a result, a number, a past event, who supports or takes part, a guarantee, a method, an enclosure, a deadline, a background.',
  'A line that is only likely or sensible is still "new" when their words do not say it. For "new", copy the claiming words exactly from the line, as few as carry the claim.',
  'Call report_claims once, with one verdict for each line and none left out.',
].join('\n');

/** What a check may be given: the design's own words by default, and a document's (with the files it read) at 40,000 characters. */
export interface ClaimCheckOptions {
  /** The word for the thing checked, in the rules: "design" by default, "document" for make_document. */
  noun?: string;
  /** How many characters of what the person and the run were given the model is shown. */
  maxGiven?: number;
}

/** The lines worth checking: words of three or more on the given boards that the person did not write themselves, each once. */
export function linesToCheck(design: Design, given: string, boardIds?: ReadonlySet<string>): string[] {
  const said = norm(given);
  const out = new Set<string>();
  for (const board of design.boards) {
    if (boardIds && !boardIds.has(board.id)) continue;
    for (const visit of walkVisible(board.root)) {
      const text = directTextOf(visit.el).replace(/\s+/g, ' ').trim();
      if (text.split(' ').length >= MIN_WORDS && !said.includes(norm(text).replace(/[.!?]+$/, ''))) out.add(text);
    }
  }
  return [...out].slice(0, MAX_LINES);
}

interface Verdict { line: number; verdict: unknown; words: string }

/** The verdicts in an answer, for lines that exist. Undefined when the model did not answer with the tool at all. */
function verdictsOf(calls: readonly ToolCall[], count: number): Verdict[] | undefined {
  const own = calls.filter((call) => call.name === TOOL.name);
  if (own.length === 0) return undefined;
  return own
    .flatMap((call) => (Array.isArray(call.input?.verdicts) ? (call.input.verdicts as Array<Record<string, unknown> | null>) : []))
    .map((v) => ({ line: Number(v?.line), verdict: v?.verdict, words: typeof v?.words === 'string' ? v.words.replace(/\s+/g, ' ').trim().replace(/[.,;:!]+$/, '') : '' }))
    .filter((v) => Number.isInteger(v.line) && v.line >= 1 && v.line <= count);
}

/** The claims an answer names: the quoted words when they stand in their line, else the whole line. Never words the person said. */
export function heldClaims(calls: readonly ToolCall[], lines: readonly string[], given: string): string[] {
  const said = norm(given);
  const out = new Set<string>();
  for (const { line, verdict, words } of verdictsOf(calls, lines.length) ?? []) {
    if (verdict !== 'new') continue;
    const text = lines[line - 1]!;
    const claim = words.length > 2 && norm(text).includes(norm(words)) ? words : text.replace(/[.,;:!]+$/, '');
    if (!said.includes(norm(claim))) out.add(claim);
  }
  return [...out];
}

export async function checkClaims(lines: readonly string[], given: string, stream: TurnStream, signal?: AbortSignal, options: ClaimCheckOptions = {}): Promise<string[]> {
  if (lines.length === 0) return [];
  const noun = options.noun ?? 'design';
  const limit = AbortSignal.timeout(LIMIT_MS);
  const until = signal ? AbortSignal.any([signal, limit]) : limit;
  const found = new Set<string>();
  let open = lines.map((_, i) => i + 1);
  try {
    // A second ask covers only the lines the first answer left out, so a short answer never passes for a clean page.
    for (let ask = 0; ask < 2 && open.length > 0; ask++) {
      const messages: ChatMessage[] = [
        { role: 'system', content: rulesFor(noun) },
        { role: 'user', content: `What the person said:\n<<<\n${given.slice(0, options.maxGiven ?? 12_000)}\n>>>\n\nThe lines of the ${noun}:\n${open.map((n) => `${n}. ${lines[n - 1]}`).join('\n')}` },
      ];
      let answered: Verdict[] | undefined;
      for await (const event of stream(messages, [TOOL], until)) {
        if (event.type !== 'final') continue;
        answered = verdictsOf(event.turn.toolCalls, lines.length);
        for (const claim of heldClaims(event.turn.toolCalls, lines, given)) found.add(claim);
        break;
      }
      if (!answered) break;
      const done = new Set(answered.map((v) => v.line));
      open = open.filter((n) => !done.has(n));
    }
  } catch {
    // No answer in time, or a refusal: what was found so far stands.
  }
  return [...found];
}
