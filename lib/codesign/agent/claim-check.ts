/**
 * Asks the model which lines of a design state something about the person's own subject that the person never said. A word list
 * cannot do this: one written from a farming brief caught 10 of 20 unseen claims. The model only points: code keeps an answer
 * when the quoted words stand in that line and not in the person's words. A check that fails or takes too long finds nothing,
 * and never stops the turn.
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
  description: 'Report every claim the person did not give. Send an empty list when there is none.',
  inputSchema: {
    type: 'object',
    properties: {
      claims: {
        type: 'array',
        items: { type: 'object', properties: { line: { type: 'integer' }, words: { type: 'string', description: 'The words that make the claim, copied exactly from that line.' } }, required: ['line', 'words'] },
      },
    },
    required: ['claims'],
  },
};

const rulesFor = (noun: string) => [
  `You check the words of a ${noun} against what the person said, before the person shows it to others.`,
  'Report a line when it states something specific about the person\'s own product, company, people, customers or event that their words do not say and do not clearly mean: a feature or specification, a result, a number, a past event, a customer, an award, a guarantee, a method, a team background.',
  'Do not report: what their words say in other words; a general remark about the world or the field; an invitation, question, wish or heading; a plain description that promises nothing.',
  'Copy the claiming words exactly from the line, as few as carry the claim. Call report_claims once.',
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

/** The answers that hold: words that stand in the line they name, and not in what the person said. */
export function heldClaims(calls: readonly ToolCall[], lines: readonly string[], given: string): string[] {
  const said = norm(given);
  const out = new Set<string>();
  for (const call of calls) {
    const claims = call.name === TOOL.name && Array.isArray(call.input?.claims) ? (call.input.claims as Array<{ line?: unknown; words?: unknown }>) : [];
    for (const claim of claims) {
      const line = lines[Number(claim?.line) - 1];
      const words = typeof claim?.words === 'string' ? claim.words.replace(/\s+/g, ' ').trim().replace(/[.,;:!]+$/, '') : '';
      if (line && words.length > 2 && norm(line).includes(norm(words)) && !said.includes(norm(words))) out.add(words);
    }
  }
  return [...out];
}

export async function checkClaims(lines: readonly string[], given: string, stream: TurnStream, signal?: AbortSignal, options: ClaimCheckOptions = {}): Promise<string[]> {
  if (lines.length === 0) return [];
  const noun = options.noun ?? 'design';
  const limit = AbortSignal.timeout(LIMIT_MS);
  const messages: ChatMessage[] = [
    { role: 'system', content: rulesFor(noun) },
    { role: 'user', content: `What the person said:\n<<<\n${given.slice(0, options.maxGiven ?? 12_000)}\n>>>\n\nThe lines of the ${noun}:\n${lines.map((line, i) => `${i + 1}. ${line}`).join('\n')}` },
  ];
  try {
    for await (const event of stream(messages, [TOOL], signal ? AbortSignal.any([signal, limit]) : limit)) {
      if (event.type === 'final') return heldClaims(event.turn.toolCalls, lines, given);
    }
  } catch {
    // No answer in time, or a refusal: the design stands, with the samples the plain checks found.
  }
  return [];
}
