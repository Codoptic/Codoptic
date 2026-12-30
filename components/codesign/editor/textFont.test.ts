import { describe, expect, it } from 'vitest';
import type { Token } from '@/lib/codesign/types';
import { fontLabel } from './textStyle';

const tokens: Token[] = [
  { name: 'font-display', value: 'Georgia, serif', kind: 'font' },
  { name: 'font-body', value: 'Inter, sans-serif', kind: 'font', label: 'Body copy' },
];

describe('fontLabel', () => {
  it('names a font token in words, never by its internal name', () => {
    expect(fontLabel('var(--font-display)', tokens)).toBe('Display font');
    expect(fontLabel('var(--font-body)', tokens)).toBe('Body copy');
  });

  it('shows the family really in use, without quotes or the rest of the stack', () => {
    expect(fontLabel('"Helvetica Neue", Arial, sans-serif', tokens)).toBe('Helvetica Neue');
  });

  it('is empty when the element sets no font', () => {
    expect(fontLabel('', tokens)).toBe('');
  });
});
