import { describe, expect, it } from 'vitest';
import type { ToolCall } from '@/lib/agent/providers/types';
import { heldRewrites, type Line } from '../line-repair';

const given = 'A 5-slide pitch deck for Brightwell Labs, a seed-stage company making soil sensors for orchards. 14 farms pay today and we raised $2.4m.';
const line = (text: string, slot?: string): Line => ({ board: 'b1', boardName: 'Board', id: `e${text.length}`, text, ...(slot ? { slot } : {}) });
const lines = [
  line('14 paying farms'),
  line('Readings on your phone every morning'),
  line('Built by people who have shipped before'),
  line('Back our seed round'),
  line('Name', 'person_0_name'),
  line('Sensors for orchards, made by Brightwell Labs'),
];
const send = (...sent: Array<[number, string]>): ToolCall[] => [{ id: 'c', name: 'rewrite_lines', input: { lines: sent.map(([n, text]) => ({ line: n, text })) } }];
const held = (calls: ToolCall[], ask: { missing?: string[]; claims?: string[] } = {}) => heldRewrites(calls, lines, { given, missing: ask.missing ?? [], claims: ask.claims ?? ['Readings on your phone', 'shipped before', 'paying farms', 'Name'] }).map((op) => ('text' in op ? op.text : ''));

describe('rewritten lines are kept only when they hold', () => {
  it('takes a plain rewrite of a line that claimed too much', () => {
    expect(held(send([2, 'Know the soil before you water']))).toEqual(['Know the soil before you water']);
  });
  it('refuses one that loses a given figure, and one that adds a figure or a person nobody gave', () => {
    expect(held(send([1, 'Farms pay today'], [2, 'Saves 30% of your water'], [5, 'Dr. Elena Rostova']))).toEqual([]);
  });
  it('refuses a line that says what another line says', () => {
    expect(held(send([2, 'Sensors for orchards by Brightwell Labs'], [3, 'Sensors made for orchards'])) ).toEqual([]);
  });
  it('refuses a line it was not asked about, and words that would not fit', () => {
    expect(held(send([4, 'Join the round'], [2, 'Know the soil before you water, and know it again tomorrow, and the day after that, all season']))).toEqual([]);
  });
  it('places a missing fact on any one line, once', () => {
    expect(held(send([4, 'We raised $2.4m. Join us'], [3, 'We raised $2.4m to grow']), { missing: ['$2.4m'], claims: [] })).toEqual(['We raised $2.4m. Join us']);
  });
  it('reads a broken answer as nothing', () => {
    expect(held([{ id: 'c', name: 'rewrite_lines', input: { lines: 'x' } } as unknown as ToolCall, ...send([99, 'Out of range'], [2, ''])])).toEqual([]);
  });
});
