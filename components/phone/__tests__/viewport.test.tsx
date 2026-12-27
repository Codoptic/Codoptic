import { describe, expect, it } from 'vitest';
import { visibleStyle } from '../viewport';

describe('the part of the screen the keyboard leaves', () => {
  it('is the visible height, moved to where the visible part starts', () => {
    expect(visibleStyle({ height: 420, top: 0 })).toEqual({ height: 420, transform: undefined });
    expect(visibleStyle({ height: 420, top: 36 })).toEqual({ height: 420, transform: 'translateY(36px)' });
  });

  it('is nothing until it has been measured', () => {
    expect(visibleStyle(null)).toBeUndefined();
  });
});
