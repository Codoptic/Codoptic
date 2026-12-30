import { describe, expect, it } from 'vitest';
import { framingFor, pictureRequest, seedFor } from '../prompt';
import { project } from './fixtures';
import type { Project, Shot } from '../types';

const shotOf = (extra: Partial<Shot> = {}): Shot => ({
  id: 's1', name: 'Door', scene: 'main', picture: 'the bakery door at dawn, warm light', action: '', references: ['owner'],
  line: '', title: null, seconds: 4, move: 'push_in', cut: 'cut', takes: [], still: null, clip: null, ...extra,
});

describe('pictureRequest', () => {
  it('puts the look first, then the references in the project order, then the shot, then framing and the no-words rule', () => {
    const p: Project = project({
      look: 'warm film grain',
      references: [
        { id: 'owner', name: 'The owner', kind: 'person', look: 'woman, 50s, apron', asset: null },
        { id: 'oven', name: 'The oven', kind: 'product', look: 'copper oven', asset: null },
      ],
    });
    const text = pictureRequest(p, shotOf({ references: ['oven', 'owner'] }), '16:9').prompt;
    expect(text.indexOf('warm film grain')).toBeLessThan(text.indexOf('woman, 50s, apron'));
    expect(text.indexOf('woman, 50s, apron')).toBeLessThan(text.indexOf('copper oven'));
    expect(text.indexOf('copper oven')).toBeLessThan(text.indexOf('the bakery door at dawn'));
    expect(text).toContain(framingFor('16:9'));
    expect(text.endsWith('No words, letters or logos in the picture.')).toBe(true);
  });

  it('leaves out a reference the shot does not use, and gives the same words for the same input', () => {
    const p = project();
    const a = pictureRequest(p, shotOf({ references: [] }), '9:16');
    expect(a.prompt).not.toContain('apron');
    expect(pictureRequest(p, shotOf(), '9:16')).toEqual(pictureRequest(p, shotOf(), '9:16'));
  });

  it('frames a tall film differently from a wide one', () => {
    expect(framingFor('9:16')).not.toBe(framingFor('16:9'));
    expect(framingFor('1:1')).toMatch(/square/);
  });

  it('keeps one seed per project and per reference, the same across calls', () => {
    expect(seedFor('p1')).toBe(seedFor('p1'));
    expect(seedFor('p1')).not.toBe(seedFor('p2'));
    expect(seedFor('p1', 'owner')).not.toBe(seedFor('p1'));
    expect(seedFor('p1', 'owner')).toBeGreaterThanOrEqual(0);
    expect(seedFor('p1')).toBeLessThan(2 ** 31);
    expect(pictureRequest(project(), shotOf(), '16:9').seed).toBe(seedFor('p1'));
  });
});
