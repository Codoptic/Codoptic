import { describe, expect, it } from 'vitest';
import { columnTwips, isFigure } from '../wordTable';

describe('word table columns', () => {
  const header = ['Item', 'Quantity', 'Unit price', 'Amount'];
  const rows = [
    ['Raised garden beds, supply and install, with a very long description that keeps going', '12', '$600.00', '$7,200.00'],
    ['Site survey', '', '', '$350.00'],
  ];

  it('gives a money column the width its longest figure needs, so it never breaks inside the number', () => {
    const { widths } = columnTwips(header, rows, 9000, 10);
    // "$7,200.00" is 9 characters: at 10 pt it needs about 9 x 115 twips, plus the cell margins.
    expect(widths[3]!).toBeGreaterThanOrEqual(9 * 115 + 280);
    expect(widths[2]!).toBeGreaterThanOrEqual(8 * 115 + 280);
  });

  it('gives the text column what is left, and the widths add up to the page width', () => {
    const { widths, fixed } = columnTwips(header, rows, 9000, 10);
    expect(fixed).toEqual([false, true, true, true]);
    expect(widths.reduce((a, b) => a + b, 0)).toBe(9000);
    expect(widths[0]!).toBeGreaterThan(widths[3]! * 3);
  });

  it('gives a figure column room for its value plus its own right margin, so the report cost table never breaks "$7,200"', () => {
    // The report's cost table: the body is 10 pt, so the figures are set at 9.5 pt with 220 + 140 twips of cell margin.
    const { widths } = columnTwips(['Item', 'Cost'], [['Raised beds', '$7,200'], ['Irrigation', '$3,400']], 9000, 9.5);
    expect(widths[1]!).toBeGreaterThanOrEqual(6 * 11.5 * 9.5 + 360);
  });

  it('keeps dates on one line as well as money', () => {
    const { widths, fixed } = columnTwips(['Task', 'Due'], [['Pay the invoice', '19 January 2027'], ['Sign', '5 February 2027']], 6000, 10);
    expect(fixed).toEqual([false, true]);
    expect(widths[1]!).toBeGreaterThanOrEqual(16 * 115);
  });

  it('reads figures with signs, units and separators as figures', () => {
    expect(isFigure('($1,200.50)')).toBe(true);
    expect(isFigure('15%')).toBe(true);
    expect(isFigure('Total')).toBe(false);
  });
});
