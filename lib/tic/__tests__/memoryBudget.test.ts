/** What Tic puts in the prompt: a character budget, the person's own facts first, then what the message is about, then the newest. */
import { describe, expect, it } from 'vitest';
import { MEMORY_CHARS, pickMemory } from '../memoryPick';
import { systemPrompt } from '../context';
import type { MemoryItem, TicProfile } from '../types';

const fact = (index: number, text: string, extra: Partial<MemoryItem> = {}): MemoryItem => ({ id: `m${index}`, text, at: index, origin: 'tic', ...extra });
const filler = (count: number) => Array.from({ length: count }, (_, index) => fact(index + 100, `Fact ${index + 100} about the weekly status report and the team ${'x'.repeat(30)}`));
const sizeOf = (items: readonly MemoryItem[]) => items.reduce((sum, item) => sum + item.text.length + 3, 0);
const tic = { id: 'tic_1', name: 'Tic', colour: 'blue', about: '', createdAt: 1 } as TicProfile;

describe('the memory budget', () => {
  it('keeps the prompt within the budget with 200 facts, and says how many were left out', () => {
    const memory = filler(200);

    const { shown, left } = pickMemory(memory, 'hello there');

    expect(MEMORY_CHARS).toBe(3_000);
    expect(sizeOf(shown)).toBeLessThanOrEqual(MEMORY_CHARS);
    expect(left).toBe(200 - shown.length);
    expect(left).toBeGreaterThan(0);
  });

  it('puts the newest first when nothing else applies', () => {
    const { shown } = pickMemory(filler(200), 'hello there');

    expect(shown[0]!.id).toBe('m299');
  });

  it('keeps an old fact the current message is about, even when the newest fill the budget', () => {
    const memory = [fact(1, 'The dentist is on Thursday'), ...filler(200)];

    const { shown } = pickMemory(memory, 'when is my dentist appointment?');

    expect(shown.map((item) => item.id)).toContain('m1');
  });

  it('keeps the facts the person wrote or kept before facts Tic noted on its own', () => {
    const memory = [fact(1, 'Sam prefers short replies', { origin: 'you' }), fact(2, 'Tic noted a sign-off style', { typed: true }), ...filler(200)];

    const { shown } = pickMemory(memory, 'what is the status');

    // Both come before any fact that only shares a word or is newer: the order between them does not matter.
    expect(shown.map((item) => item.id).slice(0, 2).sort()).toEqual(['m1', 'm2']);
  });

  it('never leaves out a fact the message is clearly about, even when the person’s own facts fill the budget', () => {
    const own = Array.from({ length: 40 }, (_, index) => fact(index + 300, `Own preference ${index} about meeting notes and agendas ${'y'.repeat(40)}`, { origin: 'you' }));
    const memory = [fact(1, 'Ana is the accountant for the Melbourne office'), ...own];

    const { shown } = pickMemory(memory, 'can you ask Ana about the Melbourne office accounts?');

    expect(shown.map((item) => item.id)).toContain('m1');
    expect(sizeOf(shown)).toBeLessThanOrEqual(MEMORY_CHARS);
  });

  it('finds a fact by one telling word, in any alphabet, before the person’s own facts fill the budget', () => {
    const own = Array.from({ length: 60 }, (_, index) => fact(index + 300, `Own preference ${index} about meeting notes and agendas ${'y'.repeat(40)}`, { origin: 'you' }));
    const memory = [fact(1, 'The dentist is on Thursday'), fact(2, 'Бабушка живёт в Перте'), fact(3, '祖母は京都に住んでいる'), ...own];

    expect(pickMemory(memory, 'when do I see the dentists?').shown[0]!.id).toBe('m1');
    expect(pickMemory(memory, 'где живёт бабушка?').shown[0]!.id).toBe('m2');
    expect(pickMemory(memory, '祖母はどこ?').shown[0]!.id).toBe('m3');
  });

  it('leaves out nothing and says nothing when everything fits', () => {
    const { shown, left } = pickMemory([fact(1, 'Sam likes tea')], 'hi');

    expect(shown).toHaveLength(1);
    expect(left).toBe(0);
  });

  it('tells Tic that more is remembered and which tool reads it, only when some was left out', () => {
    const memory = filler(200);
    const { shown, left } = pickMemory(memory, 'hello there');

    const prompt = systemPrompt({ tic, now: new Date(0), memory: shown, tasks: [], memoryMore: left });
    expect(prompt).toContain('list_memory');
    expect(prompt).toContain(`${left} more`);

    expect(systemPrompt({ tic, now: new Date(0), memory: [fact(1, 'Sam likes tea')], tasks: [] })).not.toContain('list_memory');
  });
});
