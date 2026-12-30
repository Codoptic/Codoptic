import { describe, expect, it } from 'vitest';
import { nextInTrap } from '../focusTrap';

const [a, b, c] = ['a', 'b', 'c'].map((name) => document.createElement('button') as HTMLButtonElement & { name: string }) as [HTMLElement, HTMLElement, HTMLElement];

describe('the focus trap in a sheet', () => {
  it('moves forward from the last control to the first, and backward from the first to the last', () => {
    expect(nextInTrap([a, b, c], c, false)).toBe(a);
    expect(nextInTrap([a, b, c], a, true)).toBe(c);
  });

  it('moves to the next or previous control inside the sheet', () => {
    expect(nextInTrap([a, b, c], a, false)).toBe(b);
    expect(nextInTrap([a, b, c], c, true)).toBe(b);
  });

  it('brings focus back into the sheet when it is outside', () => {
    expect(nextInTrap([a, b, c], document.body, false)).toBe(a);
    expect(nextInTrap([a, b, c], document.body, true)).toBe(c);
  });

  it('does nothing when the sheet has no control', () => {
    expect(nextInTrap([], a, false)).toBeNull();
  });
});
