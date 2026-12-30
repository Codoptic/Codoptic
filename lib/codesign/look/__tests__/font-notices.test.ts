import { describe, expect, it } from 'vitest';
import { actionableFindings } from '../fix';
import type { Finding } from '../../types';

const font = (level: 'fault' | 'advice'): Finding => ({ rule: 'font', level, board: 'b1', element: 'e1', text: 'Title asks for Fraunces but Georgia was drawn; the font did not load.' });
const overflow: Finding = { rule: 'overflow', level: 'fault', board: 'b1', element: 'e2', text: 'Title needs 120 px and has 90.' };

describe('font notices never start a repair and never reach the model', () => {
  it('drops a font fault and a font advice, and keeps every other finding', () => {
    const kept = actionableFindings([font('fault'), overflow, font('advice')]);
    expect(kept).toEqual([overflow]);
  });

  it('leaves a board with only font notices clean', () => {
    expect(actionableFindings([font('fault')]).filter((f) => f.level === 'fault')).toEqual([]);
  });
});
