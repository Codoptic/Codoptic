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

  it('flags a total said in the text that the table does not give', () => {
    const doc = {
      kind: 'report', title: 'Costs', theme: 'plain',
      pages: [{ title: 'Costs', blocks: [
        { type: 'text', text: 'The total estimated cost is $10,600.' },
        { type: 'table', header: ['Item', 'Cost'], rows: [['Beds', '$7,200'], ['Tank', '$2,400'], ['Seed', '$1,500']] },
      ] }],
    };
    const finding = checked(doc).findings.find((f) => f.check === 'figure-mismatch');
    expect(finding?.detail).toMatch(/10,600/);
    expect(finding?.detail).toMatch(/11,100/);
  });

  it('does not flag a total that the table gives', () => {
    const doc = {
      kind: 'report', title: 'Costs', theme: 'plain',
      pages: [{ title: 'Costs', blocks: [
        { type: 'text', text: 'The total estimated cost is $11,100.' },
        { type: 'table', header: ['Item', 'Cost'], rows: [['Beds', '$7,200'], ['Tank', '$2,400'], ['Seed', '$1,500']] },
      ] }],
    };
    expect(checked(doc).findings.some((f) => f.check === 'figure-mismatch')).toBe(false);
  });
});
