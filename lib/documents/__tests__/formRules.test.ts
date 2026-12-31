import { describe, expect, it } from 'vitest';
import { forgiveDocument, echoes, BARE_FORMULA, columnLetter } from '../forgiving';
import { letterRedirect } from '../letterRedirect';
import { checkDocument } from '../check';

const sheet = (columns: unknown[], rows: unknown[][], title = 'Garden budget') =>
  forgiveDocument({ kind: 'sheet', title, sheets: [{ name: 'Budget', columns, rows }] }) as { sheets: { rows: unknown[][]; columns: { header: string; format?: string }[] }[] };

const budgetCols = [
  { header: 'Item', type: 'text' },
  { header: 'Quantity', type: 'number' },
  { header: 'Unit cost', type: 'money' },
  { header: 'Total cost', type: 'money', total: true },
];

describe('bare cell arithmetic in a sheet', () => {
  it('reads B2*C2 as a formula in a money column', () => {
    const r = sheet(budgetCols, [['Raised beds', 12, 600, 'B2*C2'], ['Water tank', 1, 2400, 'B3*C3']]).sheets[0]!.rows;
    expect(r[0]![3]).toEqual({ formula: 'B2*C2' });
    expect(r[1]![3]).toEqual({ formula: 'B3*C3' });
  });
  it('leaves a text column alone, so A4-A5 stays words', () => {
    const r = sheet([{ header: 'Note', type: 'text' }, { header: 'Count', type: 'number' }], [['A4-A5', 3]]).sheets[0]!.rows;
    expect(r[0]![0]).toBe('A4-A5');
  });
  it('never reads a code column as a formula', () => {
    const r = sheet([{ header: 'Account code', type: 'text' }, { header: 'Amount', type: 'money' }], [['A1-A2', 3], ['B1+B2', 4]]).sheets[0]!.rows;
    expect(r[0]![0]).toBe('A1-A2');
  });
  it('reads arithmetic on numeric cells in the row even when the column has no money word', () => {
    const r = sheet([{ header: 'Thing', type: 'text' }, { header: 'Value', type: 'text' }, { header: 'Half', type: 'text' }], [['x', 4, 'B1/2']]).sheets[0]!.rows;
    expect(r[0]![2]).toEqual({ formula: 'B1/2' });
  });
  it('matches the bare formula pattern only for cell arithmetic', () => {
    expect(BARE_FORMULA.test('B2*C2')).toBe(true);
    expect(BARE_FORMULA.test('$B$2*C2')).toBe(true);
    expect(BARE_FORMULA.test('SUM(B2:B4)')).toBe(false);
    expect(BARE_FORMULA.test('TOTAL')).toBe(false);
  });
});

describe('total row', () => {
  it('adds a Total row with SUM when the headers ask for a total', () => {
    const rows = sheet(budgetCols, [['Raised beds', 12, 600, 'B2*C2'], ['Water tank', 1, 2400, 'B3*C3'], ['Seed', 1, 1500, 'B4*C4']]).sheets[0]!.rows;
    expect(rows.length).toBe(4);
    expect(rows[3]).toEqual(['Total', '', '', { formula: 'SUM(D2:D4)' }]);
  });
  it('does not add a second total to a sheet that has one', () => {
    const rows = sheet(budgetCols, [['Raised beds', 12, 600, 'B2*C2'], ['Total', '', '', 3000]]).sheets[0]!.rows;
    expect(rows.length).toBe(2);
  });
  it('does not add a total when nothing asks for one', () => {
    const cols = [{ header: 'Item', type: 'text' }, { header: 'Unit cost', type: 'money' }];
    const rows = sheet(cols, [['Seed', 1500], ['Tank', 2400]], 'Prices').sheets[0]!.rows;
    expect(rows.length).toBe(2);
  });
  it('does not add a total with one money row', () => {
    const rows = sheet(budgetCols, [['Seed', 1, 1500, 'B2*C2']]).sheets[0]!.rows;
    expect(rows.length).toBe(1);
  });
});

describe('deck cover', () => {
  const deck = (title: string) =>
    forgiveDocument({ kind: 'deck', title: 'Ellery Street Garden', pages: [{ title, blocks: [{ type: 'text', text: 'Proposal.' }] }, { title: 'Demand', blocks: [] }] }) as { pages: { title: string }[] };
  it('shows the document title on a generic first slide', () => {
    expect(deck('Overview').pages[0]!.title).toBe('Ellery Street Garden');
  });
  it('keeps a real first-slide title', () => {
    expect(deck('Why the garden matters').pages[0]!.title).toBe('Why the garden matters');
  });
});

describe('poster title echo', () => {
  it('drops a first heading that repeats the page title with a dash', () => {
    const doc = forgiveDocument({
      kind: 'poster',
      title: 'Garden flyer',
      pages: [{ title: 'Ellery Street Garden Open Day', blocks: [{ type: 'heading', text: 'Ellery Street Community Garden — Open Day' }, { type: 'text', text: 'Join us.' }] }],
    }) as { pages: { blocks: { type: string }[] }[] };
    expect(doc.pages[0]!.blocks.map((b) => b.type)).toEqual(['text']);
  });
  it('still matches the echo rule itself', () => {
    expect(echoes('Ellery Street Community Garden — Open Day', 'Ellery Street Garden Open Day')).toBe(true);
    expect(echoes('What is on', 'Ellery Street Garden Open Day')).toBe(false);
  });
});

describe('letter redirect', () => {
  const report = { kind: 'report', title: 'Grant Letter', sections: [{ heading: 'Request', paragraphs: ['Please fund us.'] }] };
  it('answers the first try for a letter sent as a report, and makes no file', () => {
    const msg = letterRedirect({ name: 'Grant letter', document: report }, 'Grant letter', 1_000);
    expect(msg).toMatch(/This is a letter, not a report/);
    expect(msg).toMatch(/recipe\.letter/);
    expect(msg).toMatch(/Please|1 paragraph/);
  });
  it('accepts the second try with the same name', () => {
    letterRedirect({ name: 'Second letter', document: report }, 'Second letter', 1_000);
    expect(letterRedirect({ name: 'Second letter', document: report }, 'Second letter', 2_000)).toBeUndefined();
  });
  it('does not treat a newsletter as a letter', () => {
    expect(letterRedirect({ name: 'Garden newsletter', document: { ...report, title: 'Garden newsletter' } }, 'Garden newsletter', 1_000)).toBeUndefined();
  });
  it('does not redirect a document that already says its form', () => {
    expect(letterRedirect({ name: 'Letter', document: { kind: 'report', form: 'letter', title: 'Garden grant', letter: { to: ['x'] } } }, 'Letter', 1_000)).toBeUndefined();
    expect(letterRedirect({ name: 'Grant letter', recipe: { letter: { to: 'x' } } }, 'Grant letter', 1_000)).toBeUndefined();
  });
  it('does not redirect a document already sent as a letter recipe', () => {
    expect(letterRedirect({ name: 'Grant letter', document: { recipe: { letter: { to: 'x' } } } }, 'Grant letter', 1_000)).toBeUndefined();
  });
});

describe('check reports a total that is missing', () => {
  it('is not blocking for a sheet with a total row', () => {
    const doc = forgiveDocument({ kind: 'sheet', title: 'Budget', sheets: [{ name: 'Budget', columns: budgetCols, rows: [['Seed', 1, 1500, 'B2*C2']] }] }) as never;
    expect(checkDocument(doc).ok).toBe(true);
  });
});

describe('number headers and sums (second pass)', () => {
  it('leaves "Unit number" and "Phone number" text columns as words', () => {
    const r = sheet([{ header: 'Item', type: 'text' }, { header: 'Unit number', type: 'text' }, { header: 'Phone number', type: 'text' }], [['x', 'B2-4', 'A1+A2']]).sheets[0]!.rows;
    expect(r[0]).toEqual(['x', 'B2-4', 'A1+A2']);
  });
  it('does not sum unit prices, quantities or rates', () => {
    const cols = [{ header: 'Item', type: 'text' }, { header: 'Quantity', type: 'number' }, { header: 'Unit price', type: 'money' }, { header: 'Total', type: 'money' }];
    const rows = sheet(cols, [['Seed', 2, 5, 10], ['Tank', 1, 2400, 2400]]).sheets[0]!.rows;
    expect(rows.length).toBe(3);
    expect(rows[2]).toEqual(['Total', '', '', { formula: 'SUM(D2:D3)' }]);
  });
  it('adds no total when the last row is a grand total or a SUM formula is already there', () => {
    expect(sheet(budgetCols, [['A', 1, 2, 'B2*C2'], ['B', 1, 2, 'B3*C3'], ['Grand total', '', '', 4]]).sheets[0]!.rows.length).toBe(3);
    expect(sheet(budgetCols, [['A', 1, 2, 'B2*C2'], ['B', 1, 2, '=SUM(D2:D3)']]).sheets[0]!.rows.length).toBe(2);
  });
  it('writes column letters past Z correctly', () => {
    expect(columnLetter(0)).toBe('A');
    expect(columnLetter(25)).toBe('Z');
    expect(columnLetter(26)).toBe('AA');
    expect(columnLetter(27)).toBe('AB');
  });
  it('counts total rows from the header row even when the sheet has a title', () => {
    const doc = forgiveDocument({ kind: 'sheet', title: 'Garden budget', sheets: [{ name: 'Budget', title: 'Budget for 2027', columns: budgetCols, rows: [['A', 1, 2, 'B2*C2'], ['B', 1, 3, 'B3*C3']] }] }) as { sheets: { rows: unknown[][] }[] };
    expect(doc.sheets[0]!.rows[2]).toEqual(['Total', '', '', { formula: 'SUM(D2:D3)' }]);
  });
});
