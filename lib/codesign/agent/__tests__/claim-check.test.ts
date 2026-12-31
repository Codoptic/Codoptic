import { describe, expect, it } from 'vitest';
import type { AssistantTurn, ChatMessage, ChatWithToolsStreamEvent, ToolCall } from '@/lib/agent/providers/types';
import type { Board, Design, DesignElement } from '../../types';
import { briefFacts, factsOwed } from '../brief-facts';
import { checkClaims, heldClaims, linesToCheck } from '../claim-check';
import { inventedFacts } from '../invented';
import type { TurnStream } from '../loop';

const FETE = 'Poster for our school fete, Saturday 14 March, 10am to 3pm at Glenroy Primary. Rides, cake stall, plants. Entry is free.';
const design = (...lines: string[]): Design => ({ format: 1, id: 'd1', title: 'Demo', revision: 1, pages: [{ id: 'p1', name: 'Page 1' }], boards: lines.length ? [{ id: 'b1', name: 'Poster', page: 'p1', x: 0, y: 0, w: 800, h: 1000, kind: 'poster', root: { id: 'r', tag: 'div', style: {}, children: lines.map((text, i) => ({ id: `e${i}`, tag: 'p', style: {}, children: [{ text }] }) as unknown as DesignElement) } } as unknown as Board] : [] }) as unknown as Design;
const report = (...claims: Array<{ line: number; words: string }>): ToolCall => ({ id: 'c1', name: 'report_claims', input: { verdicts: claims.map((c) => ({ ...c, verdict: 'new' })) } });
const answers = (calls: ToolCall[], seen: ChatMessage[][] = []): TurnStream => async function* (messages) {
  seen.push(messages);
  yield { type: 'final', turn: { text: '', toolCalls: calls, stopReason: 'tool_use' } as AssistantTurn } as ChatWithToolsStreamEvent;
};

describe('the claim check', () => {
  it('asks about sentences only, not labels or what the person wrote', () => {
    expect(linesToCheck(design('The fete', 'Over 40 stalls to explore', 'Entry is free.', 'Over 40 stalls to explore'), FETE)).toEqual(['Over 40 stalls to explore']);
  });
  it('keeps the words that stand in that line, else the line itself, and never what the person said', () => {
    const lines = ['Over 40 stalls to explore', 'Entry is free for all'];
    expect(heldClaims([report({ line: 1, words: 'Over 40 stalls.' }, { line: 2, words: 'Entry is free' }, { line: 9, words: 'Over 40' })], lines, FETE)).toEqual(['Over 40 stalls']);
    expect(heldClaims([report({ line: 1, words: 'live music' })], lines, FETE)).toEqual(['Over 40 stalls to explore']);
  });
  it('asks once more about the lines an answer left out, and stops there', async () => {
    const lines = ['Over 40 stalls to explore', 'Live music from midday', 'Come and say hello'];
    const seen: ChatMessage[][] = [];
    const replies = [[report()], [report({ line: 2, words: 'Live music from midday' })]];
    const lazy: TurnStream = async function* (messages) {
      seen.push(messages);
      yield { type: 'final', turn: { text: '', toolCalls: replies[seen.length - 1] ?? [], stopReason: 'tool_use' } as AssistantTurn } as ChatWithToolsStreamEvent;
    };
    expect(await checkClaims(lines, FETE, lazy)).toEqual(['Live music from midday']);
    expect(seen).toHaveLength(2);
    expect(seen[1]![1]!.content).toContain('3. Come and say hello');
  });
  it('finds nothing, and does not fail the turn, when the model gives no answer', async () => {
    const broken: TurnStream = async function* () { yield* [] as ChatWithToolsStreamEvent[]; throw new Error('503'); };
    expect(await checkClaims(['Over 40 stalls to explore'], FETE, broken)).toEqual([]);
    const seen: ChatMessage[][] = [];
    expect(await checkClaims([], FETE, answers([], seen))).toEqual([]);
    expect(seen).toHaveLength(0);
  });
  it('marks what it found on the element that still says it, and not once it is rewritten', async () => {
    const claims = await checkClaims(['All proceeds go to the new library'], FETE, answers([report({ line: 1, words: 'proceeds go to the new library' })]));
    expect(inventedFacts(design('All proceeds go to the new library'), FETE, claims).map((s) => s.facts.map((f) => f.shown))).toEqual([['proceeds go to the new library']]);
    expect(inventedFacts(design('Come and say hello'), FETE, claims)).toEqual([]);
  });
});

describe('the facts a turn owes', () => {
  const names = (brief: string) => briefFacts(brief).map((f) => f.shown);
  it('reads names, not formats, sentence openings, comparisons or days', () => {
    expect(names('Pitch deck for Brightwell Labs. Audience: the board. Tone is calm.')).toEqual(['Brightwell Labs']);
    expect(names('Instagram post, 1080x1080. Hiring baristas in Fitzroy! Clean, like Apple. PDF export, A4.')).toEqual(['Fitzroy']);
    expect(names('Poster for our Christmas market, Saturday 12 December, St Mary’s Hall. Entry $5.')).toEqual(['12 December', '$5', 'St Mary’s Hall']);
  });
  it('leaves out what the person asked to leave out', () => {
    expect(names('Report on Q3. Do not mention the $2.4m raise. Revenue was $1.2m.')).toEqual(['$1.2m']);
  });
  it('a new design owes every fact; a later change never brings back what it replaced', () => {
    expect(factsOwed(design(), design('Cake stall'), 'Entry $5.', 'Entry $5.')).toEqual(['$5']);
    expect(factsOwed(design('Entry $5'), design('Entry $6'), 'Entry $5.\nMake $5 into $6', 'Make $5 into $6')).toEqual([]);
    expect(factsOwed(design('Entry $5'), design('Entry $5'), 'Entry $5.\nWe raised $2.4m', 'We raised $2.4m')).toEqual(['$2.4m']);
  });
});
