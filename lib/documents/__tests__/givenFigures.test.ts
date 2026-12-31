import { describe, expect, it } from 'vitest';
import { figuresNotGiven } from '../givenFigures';

/** A one-page report with the given blocks. */
const page = (...blocks: unknown[]) => ({ kind: 'report', title: 'Ellery Street garden', theme: 'plain', pages: [{ title: 'Garden', blocks }] });
const text = (value: string) => ({ type: 'text', text: value });
const figures = (document: unknown, given: string) => figuresNotGiven(document, given).map((f) => f.figure);

/** The brief from the case that started this: 40 families, the tank, the grant date and two costs. */
const BRIEF = 'A six-slide deck for the council on the Ellery Street garden: 40 families are on the waiting list. The rain tank is funded. The grant closes 12 March. The costs: raised beds $7,200, irrigation $3,400.';

describe('figures the run was never given: caught', () => {
  it('catches a year the brief does not give, beside a date it does', () => {
    expect(figures(page(text('The grant closes 12 March 2025.')), BRIEF)).toEqual(['2025']);
  });

  it('catches an invented count of units', () => {
    expect(figures(page(text('Raised garden beds (20 units).')), BRIEF)).toEqual(['20']);
  });

  it('catches an invented money line in a table, and names the row', () => {
    const result = figuresNotGiven(page({ type: 'table', header: ['Item', 'Cost'], rows: [['Soil and compost', '$2,100'], ['Raised beds', '$7,200']] }), BRIEF);
    expect(result).toEqual([expect.objectContaining({ figure: '$2,100', where: 'Soil and compost' })]);
  });

  it('catches a second invented row, a tools and shed cost', () => {
    expect(figures(page({ type: 'table', header: ['Item', 'Cost'], rows: [['Tools and storage shed', '$1,800']] }), BRIEF)).toEqual(['$1,800']);
  });

  it('catches a total that is not the sum of anything given', () => {
    expect(figures(page({ type: 'table', header: ['Item', 'Cost'], rows: [['Raised beds', '$7,200'], ['Total', '$14,500']] }), BRIEF)).toEqual(['$14,500']);
  });

  it('catches a clock time the brief never gives (12 March is a date, not 12 o’clock)', () => {
    expect(figures(page(text('Ends at 12:00 pm.')), BRIEF)).toEqual(['12:00 pm']);
  });

  it('catches an invented count of people', () => {
    expect(figures(page(text('47 registered volunteers joined.')), BRIEF)).toEqual(['47']);
  });

  it('catches an invented count of organisations', () => {
    expect(figures(page(text('3 schools have signed up.')), BRIEF)).toEqual(['3']);
  });

  it('catches a number that is the given one with a digit added', () => {
    expect(figures(page(text('400 families are on the waiting list.')), BRIEF)).toEqual(['400']);
  });

  it('catches a percentage that was never given', () => {
    expect(figures(page(text('Rates rose by 15% last year.')), BRIEF)).toEqual(['15%']);
  });

  it('catches a date that is not the given one', () => {
    expect(figures(page(text('The meeting is on 20 March.')), BRIEF)).toEqual(['20 March']);
  });

  it('catches a whole year in a chart value the brief did not give', () => {
    const chart = { type: 'chart', kind: 'bar', categories: ['North', 'South', 'West'], series: [{ name: 'Sales', values: [120, 340, 500] }] };
    expect(figures(page(chart), 'Sales were 120 in the north and 340 in the south.')).toEqual(['500']);
  });

  it('catches a rate in words that the brief does not hold', () => {
    expect(figures(page(text('Ten thousand litres a year.')), 'Water use is 2,000 litres a year.')).toEqual(['Ten thousand']);
  });

  it('catches a stat block with an invented value', () => {
    expect(figures(page({ type: 'stat', value: '$2,100', label: 'Soil' }), BRIEF)).toEqual(['$2,100']);
  });
});

describe('figures the run was given, or that follow from them: not flagged', () => {
  it('accepts the same money in any writing', () => {
    expect(figures(page(text('Raised beds cost $7,200 and irrigation $3,400.')), BRIEF)).toEqual([]);
    expect(figures(page(text('Raised beds cost 7200 dollars.')), BRIEF)).toEqual([]);
    expect(figures(page(text('Irrigation costs seven thousand two hundred dollars.')), 'The costs: 7200 and 3400.')).toEqual([]);
  });

  it('accepts a number written in words the brief gives as a number', () => {
    expect(figures(page(text('Ten thousand litres a year.')), 'Water use is $10,000 a year.')).toEqual([]);
  });

  it('accepts a shortened money figure for the given one', () => {
    expect(figures(page(text('A $10k grant.')), 'The grant is $10,000.')).toEqual([]);
  });

  it('accepts an invoice with the GST worked out from the given items', () => {
    const invoice = page({
      type: 'table',
      header: ['Item', 'Qty', 'Price', 'Amount'],
      rows: [['Web design', '10', '$120', '$1,200'], ['Subtotal', '', '', '$1,200'], ['GST', '', '', '$120'], ['Total', '', '', '$1,320']],
    });
    expect(figures(invoice, 'Web design: 10 hours at $120 an hour, plus GST.')).toEqual([]);
  });

  it('accepts a budget total that adds up the given cells', () => {
    const budget = page({ type: 'table', header: ['Item', 'Cost'], rows: [['Venue', '$800'], ['Catering', '$1,200'], ['Printing', '$150'], ['Total', '$2,150']] });
    expect(figures(budget, 'Venue $800, catering $1,200, printing $150.')).toEqual([]);
  });

  it('accepts a difference of two given figures', () => {
    expect(figures(page(text('Left over: $180.')), 'Budget $500 and spent $320.')).toEqual([]);
  });

  it('accepts a simple percentage of a given figure', () => {
    expect(figures(page(text('GST of $120 on $1,200.'), text('A 10% share.')), 'The sale was $1,200, GST at 10%.')).toEqual([]);
  });

  it('accepts an agenda whose times the person gave as "from 9 to 12"', () => {
    expect(figures(page(text('9:00 am to 12:00 pm: workshop.')), 'Workshop from 9 to 12.')).toEqual([]);
  });

  it('does not check phone numbers or postcodes', () => {
    expect(figures(page(text('Call 0412 345 678 or +61 412 345 678.'), text('Ellery Street, NSW 2000.')), 'Call 0412 345 678. Ellery Street, NSW 2000.')).toEqual([]);
  });

  it('does not check a page number, or the page count in "Page 2 of 5"', () => {
    expect(figures(page(text('Page 2 of 5')), BRIEF)).toEqual([]);
  });

  it('does not check a count that heads a list of the same length', () => {
    expect(figures(page(text('3 next steps'), { type: 'bullets', items: ['Sign the lease', 'Order beds', 'Plant'] }), BRIEF)).toEqual([]);
  });

  it('does not check this year or an ordinal', () => {
    expect(figures(page(text(`Updated ${new Date().getFullYear()}. The 2nd round opens.`)), BRIEF)).toEqual([]);
  });

  it('accepts a date the brief gives without a year', () => {
    expect(figures(page(text('The grant closes 12 March.')), BRIEF)).toEqual([]);
  });

  it('accepts a date and year read from a CSV in ISO form', () => {
    expect(figures(page(text('Closes 12 March 2027.')), 'region,closes\nNorth,2027-03-12')).toEqual([]);
  });

  it('accepts a sales share and change worked out from the given rows', () => {
    expect(figures(page(text('North holds 26% of sales.')), 'North,120\nSouth,340')).toEqual([]);
  });

  it('accepts a total of a report built from a CSV the run read', () => {
    const report = page({ type: 'table', header: ['Region', 'Sales'], rows: [['North', '120'], ['South', '340'], ['West', '500'], ['Total', '960']] });
    expect(figures(report, 'region,sales\nNorth,120\nSouth,340\nWest,500')).toEqual([]);
  });

  it('accepts a figure marked as an estimate beside it', () => {
    expect(figures(page({ type: 'table', header: ['Item', 'Cost'], rows: [['Soil and compost', '$2,100 (estimate)']] }), BRIEF)).toEqual([]);
  });

  it('accepts a figure marked as a sample', () => {
    expect(figures(page(text('Sample: 47 volunteers (sample).')), BRIEF)).toEqual([]);
  });

  it('does not check a formula', () => {
    expect(figures({ kind: 'sheet', title: 'Costs', theme: 'plain', sheets: [{ name: 'Costs', columns: ['A', 'B'], rows: [['Beds', '=B2*1.1'], ['Total', 'SUM(B2:B4)']] }] }, BRIEF)).toEqual([]);
  });

  it('does not check numbers in words without a scale word, or weekdays', () => {
    expect(figures(page(text('Two families and one school will come on Friday.')), BRIEF)).toEqual([]);
  });

  it('accepts a percentage the brief gives in words', () => {
    expect(figures(page(text('A 6% rise.')), 'Costs rose 6 per cent.')).toEqual([]);
  });

  it('accepts a million figure the brief gives as £2.4m', () => {
    expect(figures(page(text('Raised 2400000 dollars.')), 'We raised £2.4m.')).toEqual([]);
  });
});

describe('a long file, and today', () => {
  it('reads a request with thousands of numbers quickly, and still finds an invented one', () => {
    const rows = Array.from({ length: 6000 }, (_, i) => `${1000 + i * 7},${(i * 13) % 97}%`).join('\n');
    const started = performance.now();
    const found = figuresNotGiven({ pages: [{ blocks: [{ type: 'text', text: 'We raised $987,654,321 last year.' }] }] }, `Write it up: 40 families, $7,200.\n${rows}`);
    expect(performance.now() - started).toBeLessThan(2000);
    expect(found.map((item) => item.figure)).toEqual(['$987,654,321']);
  });

  it('never calls today’s date invented, but does the wrong year', () => {
    const now = new Date(2026, 11, 31);
    const letter = (date: string) => figuresNotGiven({ pages: [{ blocks: [{ type: 'text', text: date }] }] }, 'Write to the council about the garden.', { now });
    expect(letter('31 December 2026')).toEqual([]);
    expect(letter('31 December 2025').map((item) => item.figure)).toEqual(['2025']);
  });
});

describe('what a real run got wrong (31 Dec 2026)', () => {
  const page = (...blocks: unknown[]) => ({ pages: [{ blocks }] });
  const brief = 'Make a report on the garden: raised beds $7,200, irrigation $3,400. Planting is June 1 to 15.';
  const names = (document: unknown) => figuresNotGiven(document, brief).map((item) => item.figure);

  it('reads settings as settings: a heading level, a width, the columns a sheet chart reads', () => {
    expect(names(page({ type: 'heading', level: 2, text: 'Costs' }, { type: 'image', path: 'a.png', alt: 'Beds', width: 460 }))).toEqual([]);
    expect(names({ sheets: [{ name: 'Costs', columns: [{ header: 'Item', width: 31 }], rows: [], chart: { labels: 0, values: [6, 9] } }] })).toEqual([]);
  });

  it('still reads a page chart’s own values', () => {
    expect(names(page({ type: 'chart', kind: 'bar', categories: ['Beds', 'Tank'], series: [{ name: 'Cost', values: [7200, 9999] }] }))).toEqual(['9999']);
  });

  it('takes “(estimate)” on a row’s name for the whole row, and only that row', () => {
    const rows = [['Raised beds', '$7,200'], ['Soil (estimate)', '$2,800'], ['Tools', '$1,650']];
    expect(names(page({ type: 'table', header: ['Item', 'Cost'], rows }))).toEqual(['$1,650']);
  });

  it('reads a range of days as two dates', () => {
    expect(names(page({ type: 'text', text: 'Planting: June 1-15.' }, { type: 'text', text: 'Planting: 1–15 June.' }))).toEqual([]);
    expect(names(page({ type: 'text', text: 'Watering: June 16-30.' }))).toEqual(['June 16', 'June 30']);
  });
});

describe('street addresses', () => {
  const names = (text: string, given: string) => figuresNotGiven({ pages: [{ blocks: [{ type: 'text', text }] }] }, given).map((item) => item.figure);

  it('names a house number nobody gave', () => {
    expect(names('Ellery Street Community Garden, 12 Ellery Street', 'A flyer for the Ellery Street garden open day at 9am.')).toEqual(['12 Ellery Street']);
  });

  it('allows the address the person gave, in either writing', () => {
    expect(names('Meet at 12 Ellery Street.', 'The garden is at 12 Ellery St, Newtown.')).toEqual([]);
  });
});
