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

  it('says in words that a step was refused or a board was read, never the words written for the agent', () => {
    expect(toolWords('The design already has a board named "Poster 1" (board-1). Change that board with change_elements or switch_layout.', false)).toBe('One step did not work, so the agent tried another way');
    expect(toolWords('<div data-cid="root" style="width:1080px">', true)).toBe('Read the board');
  });
});
