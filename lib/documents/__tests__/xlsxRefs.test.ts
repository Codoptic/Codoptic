import { describe, expect, it } from 'vitest';
import { shiftFormula } from '../xlsx';

describe('formulas across sheets', () => {
  it('shifts a reference to a titled sheet by that sheet\'s title row, not the row of the sheet it sits on', () => {
    const offsets = new Map([['Inputs', 1], ['Summary', 0]]);
    // The model counts rows from each sheet's header. Inputs has a title, so its model row 2 is sheet row 3.
    expect(shiftFormula('Inputs!C2*2', 0, offsets)).toBe('Inputs!C3*2');
    // Summary has no title: its own references shift by nothing.
    expect(shiftFormula('C2+Inputs!C2', 0, offsets)).toBe('C2+Inputs!C3');
    expect(shiftFormula("SUM(C2:C3)", 1, offsets)).toBe('SUM(C3:C4)');
    // A range with the sheet named once belongs to that sheet at both ends.
    expect(shiftFormula('COUNTA(Inputs!A2:A4)', 0, offsets)).toBe('COUNTA(Inputs!A3:A5)');
  });

  it('leaves function names alone', () => {
    expect(shiftFormula('ROUND(C2,0)', 1, new Map())).toBe('ROUND(C3,0)');
    expect(shiftFormula('LOG10(C2)', 0, new Map())).toBe('LOG10(C2)');
  });
});
