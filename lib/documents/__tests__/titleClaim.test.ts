import { describe, expect, it } from 'vitest';
import { titleClaim } from '../check';

describe('title check: a title is tested against its data', () => {
  it('flags a rise title over a fall', () => {
    expect(titleClaim('Costs rise through the year', [100, 90, 80])).toBeDefined();
  });
  it('flags a fall title over a rise', () => {
    expect(titleClaim('Spend falls by the end', [3000, 4200, 3600, 5000])).toBeDefined();
  });
  it('flags a highest title when a different category is highest', () => {
    expect(titleClaim('Q2 is the highest quarter', [3000, 4200, 3600, 1600], ['Q1', 'Q2', 'Q3', 'Q4'])).toBeUndefined();
    expect(titleClaim('Q3 is the highest quarter', [3000, 4200, 3600, 1600], ['Q1', 'Q2', 'Q3', 'Q4'])).toBeDefined();
  });
  it('flags a lowest title when a different category is lowest', () => {
    expect(titleClaim('Q4 is the lowest quarter', [3000, 4200, 3600, 1600], ['Q1', 'Q2', 'Q3', 'Q4'])).toBeUndefined();
    expect(titleClaim('Q1 is the lowest quarter', [3000, 4200, 3600, 1600], ['Q1', 'Q2', 'Q3', 'Q4'])).toBeDefined();
  });
  it('flags a double title that the last value does not meet, and a half title likewise', () => {
    expect(titleClaim('Sales double in a year', [100, 210])).toBeUndefined();
    expect(titleClaim('Sales double in a year', [100, 130])).toBeDefined();
    expect(titleClaim('Spend halves by year end', [100, 52])).toBeUndefined();
    expect(titleClaim('Spend halves by year end', [100, 90])).toBeDefined();
  });
  it('does not treat a shared word like "up" in "set up" as a rise claim', () => {
    expect(titleClaim('Set up the beds before March', [100, 80, 60])).toBeUndefined();
  });
});
