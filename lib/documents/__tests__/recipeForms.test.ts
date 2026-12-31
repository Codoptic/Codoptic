import { describe, expect, it } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { recipeToDocument } from '../recipes';
import { createDocument } from '../index';
import { modelFromCall } from '../tool';
import type { DocumentModel } from '../model';

const ok = (r: ReturnType<typeof recipeToDocument>): DocumentModel => {
  if (!r.ok) throw new Error(`recipe failed: ${r.errors.join('; ')}`);
  return r.document;
};
const checksOf = (r: ReturnType<typeof recipeToDocument>): string[] => (r.ok ? r.checks ?? [] : []);
/** Every cell and text line of a document, as one string, for checks on what it says. */
const wordsOf = (doc: DocumentModel): string => JSON.stringify(doc.pages ?? []);

const minutes = {
  recipe: 'minutes',
  title: 'Garden committee meeting (invented)',
  meeting: 'Garden committee',
  date: '12 February 2027',
  place: 'Community hall',
  attendees: ['Invented Chair', 'Invented Secretary'],
  items: [{ heading: 'Water tank', discussion: ['Two quotes were compared.'], decision: 'Choose the 5,000 litre tank.' }],
  actions: [{ action: 'Get the final quote', owner: 'Invented Secretary', due: '26 February 2027' }],
  nextMeeting: '12 March 2027',
};

describe('minutes recipe', () => {
  it('draws the meeting details, attendees, one section per item and an actions table', () => {
    const doc = ok(recipeToDocument(minutes));
    expect(doc.form).toBe('minutes');
    expect(doc.minutes?.attendees).toEqual(['Invented Chair', 'Invented Secretary']);
    expect(doc.minutes?.date).toBe('12 February 2027');
    expect(wordsOf(doc)).toContain('Choose the 5,000 litre tank.');
    expect(wordsOf(doc)).toContain('"header":["Action","Owner","Due"]');
    expect(checksOf(recipeToDocument(minutes))).toEqual([]);
  });

  it('leaves out a missing date and lists it once for the person to check', () => {
    const r = recipeToDocument({ ...minutes, date: undefined });
    expect(ok(r).minutes?.date).toBeUndefined();
    expect(checksOf(r)).toEqual(['the date of the meeting']);
  });

  it('needs an item with a heading and something said or decided', () => {
    const r = recipeToDocument({ ...minutes, items: [{ heading: 'Empty item' }] });
    expect(r.ok).toBe(false);
  });
});

const invoice = {
  recipe: 'invoice',
  title: 'Invoice (invented)',
  number: 'INV-0001',
  date: '1 February 2027',
  dueDate: '4 February 2027',
  from: { name: 'Invented Trader', address: '1 Invented Street' },
  to: { name: 'Invented Client', address: '2 Invented Road' },
  items: [
    { description: 'Raised bed', quantity: 2, unitPrice: 600 },
    { description: 'Hose and fittings', quantity: 4, unitPrice: '$85.50' },
  ],
  taxName: 'GST',
  taxRate: 10,
  payment: ['Pay by bank transfer to the invented account.', 'Quote INV-0001 as the reference.'],
};

describe('invoice recipe', () => {
  it('works out the subtotal, the tax and the total in cents, and says how to pay', () => {
    const doc = ok(recipeToDocument(invoice));
    const text = wordsOf(doc);
    // 2 x $600 + 4 x $85.50 = $1,542.00; 10% tax $154.20; total $1,696.20.
    expect(text).toContain('$1,542.00');
    expect(text).toContain('$154.20');
    expect(text).toContain('$1,696.20');
    expect(text).toContain('How to pay');
    expect(text).toContain('4 February 2027');
    expect(checksOf(recipeToDocument(invoice))).toEqual([]);
  });

  it('leaves out the due date and the tax when they are not given, and lists them to check', () => {
    const r = recipeToDocument({ ...invoice, dueDate: '', taxRate: undefined });
    const text = wordsOf(ok(r));
    expect(text).not.toContain('Due date');
    expect(text).not.toContain('Tax');
    expect(text).not.toContain('GST');
    expect(checksOf(r)).toEqual(['due date', 'tax rate, if tax applies']);
  });

  it('is written as a Word file and its reply lists the checks once', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'invoice-'));
    const made = await createDocument(ok(recipeToDocument(invoice)), dir, 'invoice');
    expect(made.ok).toBe(true);
    const model = modelFromCall({ action: 'create', name: 'invoice', document: { ...invoice, dueDate: '' } });
    expect(model.ok).toBe(true);
    if (model.ok) expect(model.checks).toContain('due date');
  });
});

const quote = {
  recipe: 'quote',
  title: 'Quote for garden works (invented)',
  number: 'Q-0042',
  date: '1 February 2027',
  validUntil: '1 March 2027',
  from: { name: 'Invented Trader' },
  to: { name: 'Invented Client' },
  scope: ['Build two raised beds and a rain tank stand.'],
  items: [{ description: 'Raised beds', quantity: 2, unitPrice: 600 }],
  taxName: 'GST',
  taxRate: 10,
  timeline: ['Start in March', 'Finish in April'],
  notIncluded: ['Soil and plants'],
};

describe('quote recipe', () => {
  it('draws the scope, the price with its total, the timeline and what is not included', () => {
    const doc = ok(recipeToDocument(quote));
    const text = wordsOf(doc);
    expect(text).toContain('Build two raised beds');
    expect(text).toContain('$1,320.00');
    expect(text).toContain('Not included');
    expect(checksOf(recipeToDocument(quote))).toEqual([]);
  });

  it('lists a missing validity date to check, and leaves it out', () => {
    const r = recipeToDocument({ ...quote, validUntil: undefined });
    expect(wordsOf(ok(r))).not.toContain('Valid until');
    expect(checksOf(r)).toEqual(['valid until date']);
  });

  it('needs the scope and at least one priced item', () => {
    expect(recipeToDocument({ ...quote, scope: [] }).ok).toBe(false);
    expect(recipeToDocument({ ...quote, items: [] }).ok).toBe(false);
  });
});

const plan = {
  recipe: 'plan',
  title: 'Garden plan (invented)',
  owner: 'Invented Lead',
  summary: 'A shared garden for forty households in its first year.',
  goal: 'Open the garden before spring.',
  phases: [
    { name: 'Design', dates: 'Jan to Feb 2027', deliverables: ['Site plan', 'Budget'] },
    { name: 'Build', dates: 'Mar to Apr 2027', deliverables: ['Beds', 'Tank'] },
  ],
  risks: [{ risk: 'Late delivery of the tank', handling: 'Order in January' }],
  nextSteps: ['Confirm the site plan'],
};

describe('plan recipe', () => {
  it('draws the summary, a phases table, risks and next steps', () => {
    const doc = ok(recipeToDocument(plan));
    const text = wordsOf(doc);
    expect(text).toContain('"header":["Phase","Dates","Deliverables"]');
    expect(text).toContain('Site plan; Budget');
    expect(text).toContain('Late delivery of the tank');
    expect(checksOf(recipeToDocument(plan))).toEqual([]);
  });

  it('lists a phase with no dates to check', () => {
    const r = recipeToDocument({ ...plan, phases: [{ name: 'Design', deliverables: ['Site plan'] }] });
    expect(checksOf(r)).toEqual(['dates for each phase']);
  });

  it('needs a summary and at least one named phase', () => {
    expect(recipeToDocument({ ...plan, summary: '' }).ok).toBe(false);
    expect(recipeToDocument({ ...plan, phases: [] }).ok).toBe(false);
  });
});
