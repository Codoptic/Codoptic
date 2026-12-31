import { describe, expect, it } from 'vitest';
import { toolWords } from './toolWords';

describe('toolWords', () => {
  it('shows the plain summary of a change', () => {
    expect(toolWords('Made the heading bold', true)).toBe('Made the heading bold');
  });

  it('never shows an internal tool name, even if one reaches the summary', () => {
    expect(toolWords('set_style: Made the heading bold', true)).toBe('Made the heading bold');
    expect(toolWords('set_style', true)).toBe('Made the change');
  });

  it('says a change that failed in words', () => {
    expect(toolWords('', false)).toBe('That change did not work');
  });
});
