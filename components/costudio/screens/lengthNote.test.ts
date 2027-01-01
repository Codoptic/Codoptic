import { expect, it } from 'vitest';
import type { Plan } from '@/lib/costudio/timeline';
import type { Shot } from '@/lib/costudio/types';
import { lengthNote } from './ShotDetails';

const shot = { id: 's1', name: 'Dough', seconds: 3, line: 'The dough rises slowly in the warm kitchen.' } as Shot;
const plan = (extra: Partial<Plan['placed'][number]>): Plan => ({
  total: 5,
  placed: [{ shot: 's1', start: 0, seconds: 5, overlap: 0, words: [{ text: 'x', start: 0, end: 4.5 }], ...extra }],
});

it('says the shot was made longer so its line is not cut, when the film grew it', () => {
  expect(lengthNote(shot, plan({ grown: true }))).toBe('Longer, so the voice is not cut');
});

it('says how long the line is when it runs past the shot, and says nothing when the shot fits', () => {
  expect(lengthNote(shot, plan({}))).toBe('4.5 of 3 s: the shot will be longer');
  expect(lengthNote(shot, plan({ words: [{ text: 'x', start: 0, end: 2 }] }))).toBeNull();
});
