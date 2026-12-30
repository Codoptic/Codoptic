import { describe, expect, it } from 'vitest';
import { recipeToDocument } from '../recipes';
import type { DocumentModel, Block } from '../model';

const ok = (r: ReturnType<typeof recipeToDocument>): DocumentModel => {
  if (!r.ok) throw new Error(`recipe failed: ${r.errors.join('; ')}`);
  return r.document;
};
const tables = (doc: DocumentModel): Extract<Block, { type: 'table' }>[] =>
  (doc.pages ?? []).flatMap((p) => p.blocks).filter((b): b is Extract<Block, { type: 'table' }> => b.type === 'table');

describe('report with its own Next steps section', () => {
  it('joins the next steps field into that section, so there is one section of that name', () => {
    const doc = ok(recipeToDocument({
      recipe: 'report',
      title: 'Garden report',
      summary: 'The garden needs $10,600.',
      sections: [
        { heading: 'Why now', paragraphs: ['Demand has grown.'] },
        { heading: 'Next steps', list: ['Confirm the site'] },
      ],
      nextSteps: ['Sign the grant', 'Order the beds'],
    }));
    const titles = (doc.pages ?? []).map((p) => p.title);
    expect(titles.filter((t) => t === 'Next steps')).toHaveLength(1);
    const steps = (doc.pages ?? []).find((p) => p.title === 'Next steps')!.blocks.find((b) => b.type === 'bullets');
    expect(steps).toEqual({ type: 'bullets', items: ['Confirm the site', 'Sign the grant', 'Order the beds'] });
  });
});

describe('invoice layout', () => {
  const invoice = {
    recipe: 'invoice',
    title: 'Invoice',
    number: 'INV-0042',
    date: '5 January 2027',
    dueDate: '19 January 2027',
    from: { name: 'Invented Carpentry Co', address: '4 Sample Street, Testville 3000' },
    to: { name: 'Example Council', address: '1 Sample Road, Testville 3000' },
    items: [{ description: 'Raised garden beds', quantity: 12, unitPrice: '$600' }, { description: 'Site survey', amount: '$350' }],
    taxRate: 10,
    taxName: 'GST',
    payment: ['Account name: Invented Carpentry Co'],
  };

  it('sets the sender and recipient side by side, and the number and dates as a row of labels', () => {
    const doc = ok(recipeToDocument(invoice));
    const [details, from, price] = tables(doc);
    expect(details?.plain).toBe(true);
    expect(details?.header).toEqual(['Invoice number', 'Date', 'Due date']);
    expect(from?.plain).toBe(true);
    expect(from?.header).toEqual(['From', 'To']);
    expect(from?.rows[0]).toEqual(['Invented Carpentry Co\n4 Sample Street, Testville 3000', 'Example Council\n1 Sample Road, Testville 3000']);
    expect(price?.summaryRows).toBe(3);
    const text = JSON.stringify(doc.pages);
    expect(text).not.toMatch(/"Invoice number: |"From: |"To: /);
  });
});

describe('plan layout', () => {
  it('puts the owner on one quiet line under the title, not as a Label: value line', () => {
    const doc = ok(recipeToDocument({
      recipe: 'plan',
      title: 'Garden plan',
      owner: 'Invented Person',
      summary: 'Build the garden in three phases.',
      phases: [{ name: 'Site', dates: 'Jan 2027', deliverables: ['Lease signed'] }],
    }));
    expect(doc.subtitle).toBe('Owner: Invented Person');
    expect(JSON.stringify(doc.pages)).not.toContain('Owner: ');
  });
});

describe('minutes layout', () => {
  it('shows the next meeting in the details at the top, not as a line that can stand alone on a page', () => {
    const doc = ok(recipeToDocument({
      recipe: 'minutes',
      title: 'Garden committee meeting',
      date: '12 February 2027',
      attendees: ['Invented Chair'],
      items: [{ heading: 'Water tank', discussion: ['Two quotes were compared.'], decision: 'Choose the tank.' }],
      actions: [{ action: 'Get the quote', owner: 'Invented Secretary', due: '26 February 2027' }],
      nextMeeting: '12 March 2027',
    }));
    expect(doc.minutes?.nextMeeting).toBe('12 March 2027');
    expect(JSON.stringify(doc.pages)).not.toContain('Next meeting: ');
  });
});
