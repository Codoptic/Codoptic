import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import unzipper from 'unzipper';
import { recipeToDocument } from '../recipes';
import { createDocument } from '../index';

const ok = (r: ReturnType<typeof recipeToDocument>) => {
  if (!r.ok) throw new Error(`recipe failed: ${r.errors.join('; ')}`);
  return r.document;
};

describe('letter recipe', () => {
  const letter = {
    recipe: 'letter',
    from: { name: 'Invented Person', role: 'Garden Lead', address: '1 Invented Street, Testville' },
    to: ['Grants Team', 'Invented Council'],
    date: '4 January 2027',
    subject: 'Request for the $10,000 garden grant',
    greeting: 'Dear Grants Team',
    paragraphs: ['We ask for a grant of $10,000.', 'The rain tank is funded.'],
    closing: 'Yours sincerely',
    signature: { name: 'Invented Person', role: 'Garden Lead' },
  };

  it('draws the sender, date, recipient, subject, body and signer from named fields', () => {
    const doc = ok(recipeToDocument(letter));
    expect(doc.kind).toBe('report');
    expect(doc.form).toBe('letter');
    expect(doc.letter?.from).toEqual(['Invented Person', 'Garden Lead', '1 Invented Street, Testville']);
    expect(doc.letter?.to).toEqual(['Grants Team', 'Invented Council']);
    expect(doc.letter?.subject).toBe('Request for the $10,000 garden grant');
    expect(doc.letter?.signOff).toBe('Yours sincerely');
    expect(doc.letter?.signer).toBe('Invented Person');
    expect(doc.letter?.signerRole).toBe('Garden Lead');
    expect(doc.pages?.[0]?.blocks.map((b) => (b.type === 'text' ? b.text : b.type))).toEqual(['We ask for a grant of $10,000.', 'The rain tank is funded.']);
  });

  it('leaves out a missing address and any bracket placeholder, and never shows one', () => {
    const doc = ok(recipeToDocument({ ...letter, from: { name: 'Invented Person', role: 'Garden Lead', address: '[Street address]' }, to: [{ name: 'Grants Team', address: 'TBC' }] }));
    expect(doc.letter?.from).toEqual(['Invented Person', 'Garden Lead']);
    expect(doc.letter?.to).toEqual(['Grants Team']);
  });

  it('says what is missing when the subject or the body is absent', () => {
    const r = recipeToDocument({ ...letter, subject: '', paragraphs: [] });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join(' ')).toMatch(/subject.*paragraphs|paragraphs.*subject/);
  });

  it('writes a letter with nothing after the signature except the enclosure', async () => {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'recipe-letter-'));
    const made = await createDocument(ok(recipeToDocument({ ...letter, enclosed: 'budget' })), folder, 'Grant letter');
    expect(made.ok, JSON.stringify(made.errors)).toBe(true);
    const zip = await unzipper.Open.buffer(await readFile(made.path!));
    const xml = (await zip.files.find((f) => f.path === 'word/document.xml')!.buffer()).toString('utf8');
    expect(xml).not.toMatch(/<w:tbl>/);
    const paragraphs = [...xml.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)].map((m) => [...m[0].matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((t) => t[1]).join('')).filter((t) => t.trim());
    expect(paragraphs.at(-1)).toBe('Enclosed: budget');
    expect(paragraphs.indexOf('Dear Grants Team')).toBeGreaterThan(paragraphs.indexOf('Garden Lead'));
  }, 120_000);
});

describe('brief recipe', () => {
  const brief = {
    recipe: 'brief',
    title: 'Ellery Street garden',
    summary: 'The garden can open in spring once the grant is signed.',
    facts: [{ label: 'On the waiting list', value: '40 families' }, { label: 'Rain tank', value: 'Funded' }, { label: 'Grant closes', value: '12 March' }],
    sections: [{ heading: 'Why now', text: 'Demand has grown.' }, { heading: 'Costs', text: ['Raised beds $7,200.', 'Irrigation $3,400.'] }],
    ask: 'Approve the grant of $10,000 by 12 March.',
    contact: 'Invented Person, Garden Lead',
  };

  it('gives each fact once, as a number row, and the ask in a side column', () => {
    const doc = ok(recipeToDocument(brief));
    const page = doc.pages?.[0];
    expect(doc.form).toBe('brief');
    expect(page?.title).toBeUndefined();
    expect(page?.blocks.filter((b) => b.type === 'stat')).toHaveLength(3);
    expect(page?.aside?.map((b) => (b.type === 'heading' || b.type === 'text' ? b.text : b.type))).toEqual(['The ask', 'Approve the grant of $10,000 by 12 March.']);
    expect(page?.notes).toBe('Invented Person, Garden Lead');
    const text = JSON.stringify(doc);
    expect(text.split('Ellery Street garden').length - 1).toBe(1);
  });

  it('refuses more than five facts or more than three sections', () => {
    const r = recipeToDocument({ ...brief, facts: Array.from({ length: 6 }, (_, i) => ({ label: `L${i}`, value: `V${i}` })) });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join(' ')).toMatch(/3 to 5 facts/);
  });
});

describe('report recipe', () => {
  const report = {
    recipe: 'report',
    title: 'Garden report',
    subtitle: 'For the council',
    summary: 'The garden needs $10,600 and 40 families are waiting.',
    sections: [
      { heading: 'Why now', paragraphs: ['Demand has grown.'] },
      { heading: 'Costs', paragraphs: ['Two items make up the budget.'], table: { header: ['Item', 'Cost'], rows: [['Raised beds', '$7,200'], ['Irrigation', '$3,400']] } },
      { heading: 'Who is waiting', paragraphs: ['Families on the list.'], list: ['Families with children', 'Older residents'] },
    ],
    nextSteps: ['Sign the grant', 'Order the beds'],
  };

  it('turns each section into a page, with the summary first and next steps last', () => {
    const doc = ok(recipeToDocument(report));
    expect(doc.kind).toBe('report');
    expect(doc.pages?.map((p) => p.title)).toEqual(['Summary', 'Why now', 'Costs', 'Who is waiting', 'Next steps']);
    const costs = doc.pages?.[2]?.blocks.map((b) => b.type);
    expect(costs).toEqual(['text', 'table']);
    expect(doc.pages?.[3]?.blocks.map((b) => b.type)).toEqual(['text', 'bullets']);
  });

  it('starts each section on a new page, so the sections do not share pages', () => {
    const doc = ok(recipeToDocument(report));
    expect(doc.pages?.[0]?.newPage).toBeUndefined();
    expect(doc.pages?.slice(1).every((p) => p.newPage === true)).toBe(true);
  });
});

describe('budget recipe', () => {
  it('writes typed columns, numbers read from text, and a total row with real formulas', () => {
    const doc = ok(recipeToDocument({
      recipe: 'budget',
      title: 'Garden budget',
      columns: [{ header: 'Item', type: 'text' }, { header: 'Unit cost', type: 'money' }, { header: 'Quantity', type: 'number' }, { header: 'Line total', type: 'money', total: true }],
      rows: [['Raised beds', '$600', 12, { formula: 'B2*C2' }], ['Water tank', 2400, '1', { formula: 'B3*C3' }]],
    }));
    expect(doc.kind).toBe('sheet');
    const sheet = doc.sheets?.[0];
    expect(sheet?.title).toBe('Garden budget');
    expect(sheet?.freezeHeader).toBe(true);
    expect(sheet?.columns.map((c) => c.format)).toEqual([undefined, 'currency', 'number', 'currency']);
    expect(sheet?.rows[0]?.[1]).toBe(600);
    expect(sheet?.rows[1]?.[2]).toBe(1);
    expect(sheet?.rows.at(-1)).toEqual(['Total', '', '', { formula: 'SUM(D2:D3)' }]);
  });

  it('reads a formula written as text, such as "=B2*C2", as a real formula', () => {
    const doc = ok(recipeToDocument({
      recipe: 'budget',
      title: 'Garden budget',
      columns: [{ header: 'Item', type: 'text' }, { header: 'Quantity', type: 'number' }, { header: 'Unit cost', type: 'money' }, { header: 'Total', type: 'money', total: true }],
      rows: [['Raised beds', 12, '$600', '=B2*C2']],
    }));
    expect(doc.sheets?.[0]?.rows[0]?.[3]).toEqual({ formula: 'B2*C2' });
    expect(doc.sheets?.[0]?.rows.at(-1)?.[3]).toEqual({ formula: 'SUM(D2:D2)' });
  });
});

describe('the make_document tool and recipes', () => {
  it('names every recipe and how to send one, so a small model can choose it', async () => {
    const { MAKE_DOCUMENT_DESCRIPTION } = await import('../tool');
    for (const name of ['letter', 'brief', 'report', 'budget']) expect(MAKE_DOCUMENT_DESCRIPTION).toContain(name);
    expect(MAKE_DOCUMENT_DESCRIPTION).toContain('document.recipe');
  });

  it('makes a letter file from a recipe in one call, and the reply names the drawn pages', async () => {
    const { runMakeDocument } = await import('../tool');
    const folder = await mkdtemp(path.join(os.tmpdir(), 'recipe-tool-'));
    const out = await runMakeDocument({ action: 'create', name: 'Grant letter', document: { recipe: 'letter', from: { name: 'Invented Person', role: 'Garden Lead' }, to: ['Grants Team'], date: '4 January 2027', subject: 'Garden grant', greeting: 'Dear Grants Team', paragraphs: ['Invented words.'], closing: 'Yours sincerely', signature: { name: 'Invented Person', role: 'Garden Lead' } } }, folder, async () => ({ pictures: [] }));
    expect(out.failed, out.text).toBeFalsy();
    expect(out.files?.[0]?.name).toBe('Grant letter.docx');
    expect(out.text).not.toMatch(/with 0 pages/);
  }, 120_000);
});
