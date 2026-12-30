import { describe, expect, it } from 'vitest';
import { factsIn, inventedFacts, samplesLine } from '../invented';
import type { Board, Design, DesignElement } from '../../types';

function el(id: string, text: string, extra: Partial<DesignElement> = {}): DesignElement {
  return { id, tag: 'p', style: {}, children: [{ text }], ...extra } as DesignElement;
}

function board(id: string, name: string, children: DesignElement[]): Board {
  return {
    id, name, page: 'p1', x: 0, y: 0, w: 1080, h: 1080, kind: 'social',
    root: { id: `${id}-root`, tag: 'div', style: {}, children },
  } as unknown as Board;
}

function design(boards: Board[]): Design {
  return { format: 1, id: 'd1', title: 'Demo', revision: 1, pages: [{ id: 'p1', name: 'Page 1' }], boards, notes: [], tokens: [], tweaks: [], states: {}, components: [], comments: [], assets: {}, createdAt: 0, updatedAt: 0 } as unknown as Design;
}

function invented(boards: Board[], given: string) {
  return inventedFacts(design(boards), given).flatMap((s) => s.facts.map((f) => f.shown));
}

describe('invented facts: figures, dates and times', () => {
  it('a figure the words do not give is a sample', () => {
    expect(invented([board('b1', 'The problem', [el('e1', '40% of water is wasted')])], 'Our farms waste water')).toEqual(['40%']);
  });

  it('a year the words do not give is a sample, but this year and a copyright line are not', () => {
    const now = new Date().getFullYear();
    expect(invented([board('b1', 'Cover', [el('e1', `Seed Round ${now - 2}`)])], 'A pitch deck')).toEqual([`${now - 2}`]);
    expect(invented([board('b1', 'Cover', [el('e1', `Annual review ${now - 2}`)])], `Our ${now - 2} annual review`)).toEqual([]);
    expect(invented([board('b1', 'Home', [el('e1', `Spring ${now}`), el('e2', '© 2019 Juniper')])], 'A landing page')).toEqual([]);
  });

  it('a derived form of a given figure is not a sample', () => {
    expect(invented([board('b1', 'Home', [el('e1', '+6% deposits')])], 'Q3 deposits up 6%')).toEqual([]);
    expect(invented([board('b1', 'Home', [el('e1', 'Raised $2.4m')])], 'We raised 2.4 million')).toEqual([]);
    expect(invented([board('b1', 'Home', [el('e1', '$2.4m')])], 'We raised 2.4 million')).toEqual([]);
    expect(invented([board('b1', 'Home', [el('e1', 'Fri 12 June')])], 'Friday 12 June, doors 7pm')).toEqual([]);
    expect(invented([board('b1', 'Home', [el('e1', 'Doors 7:00 PM')])], 'doors 7pm')).toEqual([]);
  });

  it('a date the words do not give is a sample', () => {
    expect(invented([board('b1', 'Home', [el('e1', 'Saturday 4 July')])], 'Friday 12 June')).toEqual(['4 July']);
  });

  it('counts such as 01 and 02, page numbers and ordinals are not facts', () => {
    expect(invented([board('b1', 'Home', [el('e1', '01'), el('e2', '02'), el('e3', 'Page 3'), el('e4', 'Step 2'), el('e5', '2nd floor')])], '')).toEqual([]);
  });

  it('a bare count is a sample when the words do not give it', () => {
    expect(invented([board('b1', 'The problem', [el('e1', '12 growers asked')])], 'growers asked')).toEqual(['12']);
  });
});

describe('invented facts: contact details, addresses, names, quotations and sources', () => {
  it('an email address the words do not give is a sample', () => {
    expect(invented([board('b1', 'Home', [el('e1', 'hello@brightwell.example')])], 'contact us')).toEqual(['hello@brightwell.example']);
  });

  it('a web address the words give is not a sample', () => {
    expect(invented([board('b1', 'Home', [el('e1', 'riversidejazz.example')])], 'tickets at riversidejazz.example')).toEqual([]);
  });

  it('a street address the words do not give is a sample', () => {
    expect(invented([board('b1', 'Home', [el('e1', '12 Mill Road')])], 'Old Mill Hall')).toEqual(['12 Mill Road']);
  });

  it('a quotation nobody gave is a sample named as the customer quotation', () => {
    const b = board('b1', 'Home', [el('e1', '“Juniper walks my dog like family.”', { tag: 'blockquote', name: 'Customer quote' })]);
    expect(inventedFacts(design([b]), 'Juniper Pet Care in Maplewood')[0]?.facts[0]?.shown).toBe('the customer quotation');
  });

  it('a quotation the words give is not a sample', () => {
    const b = board('b1', 'Home', [el('e1', '“Juniper walks my dog like family.”')]);
    expect(invented([b], 'They said "Juniper walks my dog like family."')).toEqual([]);
  });

  it('a person name in a sign-off or a name field is a sample unless given', () => {
    const b = board('b1', 'Certificate', [el('e1', 'Dana Okafor', { name: 'Recipient name' }), el('e2', '— Priya Nair, course lead')]);
    expect(invented([b], 'certificate for Dana Okafor, signed by the course lead')).toEqual(['Priya Nair']);
  });

  it('a source line that claims data exists is a sample unless given', () => {
    const b = board('b1', 'The problem', [el('e1', 'Source: Brightwell Labs Field Data')]);
    expect(invented([b], 'soil sensors for orchards')).toEqual(['the source line']);
  });
});

describe('invented facts: the reply names them by board', () => {
  it('lists the samples in plain words, by board', () => {
    const boards = [
      board('b1', 'The problem', [el('e1', '40% wasted'), el('e2', '25% lost'), el('e3', '12 growers'), el('e4', '30% more')]),
      board('b2', 'Home', [el('e5', '“Juniper walks my dog like family.”', { tag: 'blockquote', name: 'Customer quote' })]),
    ];
    const line = samplesLine(inventedFacts(design(boards), 'orchards and growers'));
    expect(line).toBe('Samples to replace: The problem: 40%, 25%, 12 and 30%. Home: the customer quotation.');
  });

  it('is empty when nothing was invented', () => {
    expect(samplesLine([])).toBe('');
  });
});

describe('factsIn', () => {
  it('reads a time with the minutes it means', () => {
    expect(factsIn('7:30pm').map((f) => f.key)).toEqual(['t1170']);
  });
});

describe('the sample mark', () => {
  it('data-sample is an allowed attribute, so a model can set it and the editor can read it', async () => {
    const { ATTR_SET } = await import('../../allow');
    expect(ATTR_SET.has('data-sample')).toBe(true);
  });
});

describe('a board with many invented prices is named as a group', () => {
  it('six invented prices on a price list are named as all six prices', () => {
    const rows = ['$25', '$35', '$45', '$55', '$65', '$75'].map((p, i) => el(`p${i}`, p));
    const line = samplesLine(inventedFacts(design([board('b1', 'Price list', rows)]), 'Kestrel Print Shop prices per 100'));
    expect(line).toBe('Samples to replace: Price list: all six prices.');
  });
});

describe('invented facts: weekdays, deadlines and counts', () => {
  it('a weekday the words do not give, such as a deadline, is a sample', () => {
    expect(invented([board('b1', 'Ask', [el('e1', 'Reply by Friday')])], 'Bakery launch')).toEqual(['Friday']);
  });

  it('a weekday the words give is not a sample', () => {
    expect(invented([board('b1', 'Ask', [el('e1', 'Friday night live')])], 'Friday night, live music')).toEqual([]);
  });

  it('a deadline such as by tomorrow is a sample unless the words give it', () => {
    expect(invented([board('b1', 'Ask', [el('e1', 'Reply by tomorrow')])], 'Bakery launch')).toEqual(['by tomorrow']);
    expect(invented([board('b1', 'Ask', [el('e1', 'Reply by tomorrow')])], 'Reply by tomorrow')).toEqual([]);
  });

  it('a percentage and a day count in one line are samples unless given', () => {
    expect(invented([board('b1', 'Home', [el('e1', '100% insured')])], 'Bakery launch')).toEqual(['100%']);
    expect(invented([board('b1', 'Home', [el('e1', 'Open 5 days a week')])], 'Bakery launch')).toEqual(['5']);
  });

  it('a count whose number sits in its own element, with its unit beside it, is a sample', () => {
    const parent = { id: 'e1', tag: 'p', style: {}, children: [{ id: 'e2', tag: 'span', style: {}, children: [{ text: '5' }] }, { text: ' days a week' }] } as unknown as DesignElement;
    expect(invented([board('b1', 'Home', [parent])], 'Bakery launch')).toEqual(['5 days']);
    expect(invented([board('b1', 'Home', [parent])], 'Open 5 days a week')).toEqual([]);
  });

  it('a lone number that is a step numeral is not a fact', () => {
    const step = { id: 'e1', tag: 'div', style: {}, children: [{ id: 'e2', tag: 'span', style: {}, children: [{ text: '1' }] }, { id: 'e3', tag: 'p', style: {}, children: [{ text: 'Mix the dough' }] }] } as unknown as DesignElement;
    expect(invented([board('b1', 'Steps', [step])], 'Bakery launch')).toEqual([]);
  });
});
