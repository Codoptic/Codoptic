/**
 * Puts right the words of a finished design: a fact the person gave that no board holds, and a line that claims what they never
 * said. The model writes words and nothing else. Given every design tool for this, it redrew the deck: five slides that all said
 * "Brightwell Labs is a seed-stage company", with the 14 farms gone, in 170 seconds (31 Dec 2026). So the code numbers the lines,
 * the model sends new words for some of them, and the code keeps a rewrite only when it loses no given fact, brings in no new one,
 * fits where it goes and says something no other line says.
 */
import type { ChatMessage, ToolCall, ToolSpec as ProviderToolSpec } from '@/lib/agent/providers/types';
import { directTextOf, walkVisible } from '../checks/context';
import type { Design, DesignOp } from '../types';
import { factsNotGiven, isMadeUpPerson } from './figures';
import { factRepairPrompt } from './brief-facts';
import { factsIn, givenSet, isGiven, norm } from './invented';
import type { TurnStream } from './loop';

const LIMIT_MS = 45_000;
const MAX_LINES = 120;
/** Two lines that share this much of their wording say the same thing. */
const SAME = 0.8;

export interface Line {
  board: string;
  boardName: string;
  id: string;
  slot?: string;
  text: string;
}

const TOOL: ProviderToolSpec = {
  name: 'rewrite_lines',
  description: 'Send new words for the lines that need them, each by its number.',
  inputSchema: {
    type: 'object',
    properties: { lines: { type: 'array', items: { type: 'object', properties: { line: { type: 'integer' }, text: { type: 'string', description: 'The whole new line.' } }, required: ['line', 'text'] } } },
    required: ['lines'],
  },
};

const RULES = [
  'You edit the words of a finished design. You cannot change its layout. Send new words with rewrite_lines, once.',
  'Rewrite only the lines you are asked about, plus one line for each missing fact. Keep every fact the person gave that a line already holds.',
  'A rewritten line keeps its job on the page and about its length. It may say what the person said, or a general point about their field that promises nothing about them. It never says what another line already says.',
  'Never add a figure, name, date, result or feature the person did not give.',
].join('\n');

/** The lines of the design whose words can be replaced without touching anything else. */
export function wordLines(design: Design, boardIds?: ReadonlySet<string>): Line[] {
  const out: Line[] = [];
  for (const board of design.boards) {
    if (boardIds && !boardIds.has(board.id)) continue;
    for (const { el } of walkVisible(board.root)) {
      const text = directTextOf(el).replace(/\s+/g, ' ').trim();
      if (text && el.children.every((child) => 'text' in child)) out.push({ board: board.id, boardName: board.name, id: el.id, slot: el.name, text });
    }
  }
  return out.slice(0, MAX_LINES);
}

const wordsOf = (text: string) => new Set(norm(text).split(/[^\p{L}\p{N}$%.]+/u).filter((w) => w.length > 2));

function saysTheSame(a: string, b: string): boolean {
  const [x, y] = [wordsOf(a), wordsOf(b)];
  if (x.size === 0 || y.size === 0) return norm(a) === norm(b);
  const shared = [...x].filter((w) => y.has(w)).length;
  return shared / Math.min(x.size, y.size) >= SAME && Math.min(x.size, y.size) > 1;
}

/** The rewrites that hold, as changes to the design. Each refusal leaves the line as it was. */
export function heldRewrites(calls: readonly ToolCall[], lines: readonly Line[], ask: { missing: readonly string[]; claims: readonly string[]; given: string }): DesignOp[] {
  const given = givenSet(ask.given);
  const now = lines.map((line) => line.text);
  const ops: DesignOp[] = [];
  const done = new Set<number>();
  const owed = new Set(ask.missing.map(norm));
  for (const call of calls) {
    const sent = call.name === TOOL.name && Array.isArray(call.input?.lines) ? (call.input.lines as Array<{ line?: unknown; text?: unknown }>) : [];
    for (const item of sent) {
      const at = Number(item?.line) - 1;
      const line = lines[at];
      const text = typeof item?.text === 'string' ? item.text.replace(/\s+/g, ' ').trim() : '';
      if (!line || !text || done.has(at) || text === line.text) continue;
      const brings = [...owed].filter((fact) => norm(text).includes(fact) && !norm(line.text).includes(fact));
      const flagged = ask.claims.some((claim) => norm(line.text).includes(norm(claim)));
      if (!flagged && brings.length === 0) continue;
      if (text.length > line.text.length * (brings.length ? 1.6 : 1.3) + (brings.length ? 25 : 15)) continue;
      const loses = factsIn(line.text, { plain: true }).some((fact) => isGiven(fact, given) && !(fact.key ? givenSet(text).keys.has(fact.key) : norm(text).includes(fact.norm)));
      if (loses || factsNotGiven({ words: text }, ask.given).length || isMadeUpPerson(line.slot, text, ask.given)) continue;
      if (now.some((other, i) => i !== at && saysTheSame(text, other))) continue;
      now[at] = text;
      done.add(at);
      brings.forEach((fact) => owed.delete(fact));
      ops.push({ op: 'text', board: line.board, id: line.id, text });
    }
  }
  return ops;
}

/** Asks once. No answer in time, or a refusal, changes nothing: the reply then names what is still open. */
export async function repairLines(design: Design, ask: { missing: string[]; claims: string[]; given: string; boards?: ReadonlySet<string> }, stream: TurnStream, signal?: AbortSignal): Promise<DesignOp[]> {
  const lines = wordLines(design, ask.boards);
  if (lines.length === 0) return [];
  const limit = AbortSignal.timeout(LIMIT_MS);
  let board = '';
  const listed = lines.map((line, i) => {
    const head = line.board === board ? '' : `Board "${line.boardName}":\n`;
    board = line.board;
    return `${head}${i + 1}. ${line.text}`;
  });
  const messages: ChatMessage[] = [
    { role: 'system', content: RULES },
    { role: 'user', content: `What the person said:\n<<<\n${ask.given.slice(0, 12_000)}\n>>>\n\nThe lines of the design:\n${listed.join('\n')}\n\n${factRepairPrompt(ask.missing, ask.claims, ask.given)}` },
  ];
  try {
    for await (const event of stream(messages, [TOOL], signal ? AbortSignal.any([signal, limit]) : limit)) {
      if (event.type === 'final') return heldRewrites(event.turn.toolCalls, lines, ask);
    }
  } catch {
    // The design stands as it was drawn.
  }
  return [];
}
