import { describe, expect, it } from 'vitest';
import { exportFileName } from './fileName';

describe('the name a saved film gets', () => {
  it('uses the film title and the shape, marks a draft, and ends in .mp4', () => {
    expect(exportFileName('Rain on the window', { format: '9:16', draft: false })).toBe('Rain on the window 9x16.mp4');
    expect(exportFileName('Rain on the window', { format: '16:9', draft: true })).toBe('Rain on the window 16x9 draft.mp4');
  });

  it('takes out characters a file name cannot hold, and falls back to Film when the title is empty', () => {
    expect(exportFileName('Bread: a/b "day"?', { format: '1:1', draft: false })).toBe('Bread a b day 1x1.mp4');
    expect(exportFileName('   ', { format: '4:5', draft: false })).toBe('Film 4x5.mp4');
  });
});
