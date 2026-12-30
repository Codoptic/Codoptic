import { describe, expect, it } from 'vitest';
import { checkDocument } from '../check';
import { forgiveDocument } from '../forgiving';
import { validateDocument } from '../model';

function checked(doc: unknown) {
  const valid = validateDocument(forgiveDocument(doc));
  if (!valid.ok) throw new Error(valid.errors.join('; '));
  return checkDocument(valid.document);
}

describe('figures said in a paragraph', () => {
  it('names a paragraph that holds four or more figures and says to use a table, a number row or a chart', () => {
    const doc = {
      kind: 'report', title: 'Costs', theme: 'plain',
      pages: [{ title: 'Costs', blocks: [{ type: 'text', text: 'Beds cost $7,200, the tank $2,400, seed $1,500 and labour $3,000 in all.' }] }],
    };
    const report = checked(doc);
    const finding = report.findings.find((f) => f.check === 'figures-in-text');
    expect(finding?.detail).toMatch(/4 figures/);
    expect(finding?.detail).toMatch(/table, a number row or a chart/);
  });

  it('does not flag a paragraph with three figures', () => {
    const doc = {
      kind: 'report', title: 'Costs', theme: 'plain',
      pages: [{ title: 'Costs', blocks: [{ type: 'text', text: 'Beds cost $7,200, the tank $2,400 and seed $1,500.' }] }],
    };
    expect(checked(doc).findings.some((f) => f.check === 'figures-in-text')).toBe(false);
  });
});
