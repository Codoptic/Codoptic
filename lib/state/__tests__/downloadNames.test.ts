import { describe, expect, it } from 'vitest';
import { safeDownloadName } from '../persistence';
import { withUniqueNames } from '@/lib/export/archive';

describe('safeDownloadName', () => {
  it('removes slashes and control characters from a project name', () => {
    expect(safeDownloadName('Billing/Ledger: v2\n')).toBe('Billing Ledger v2');
  });

  it('falls back to a plain name when nothing is left', () => {
    expect(safeDownloadName('  ///  ')).toBe('diagram');
  });
});

describe('withUniqueNames', () => {
  it('keeps two files with the same name from overwriting each other', () => {
    const files = withUniqueNames([
      { name: 'payments.svg', content: 'a' },
      { name: 'payments.svg', content: 'b' },
      { name: 'payments.svg', content: 'c' },
    ]);
    expect(files.map((f) => f.name)).toEqual(['payments.svg', 'payments-2.svg', 'payments-3.svg']);
    expect(files.map((f) => f.content)).toEqual(['a', 'b', 'c']);
  });
});
