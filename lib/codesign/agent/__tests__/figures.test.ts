import { describe, expect, it } from 'vitest';
import { findLayout } from '../../layouts';
import { factsNotGiven, figuresGiven, figuresNeeded, makesClaims, needsQuote, onlyGivenPeople } from '../figures';
import { checkPlan } from '../plan';

const BRIEF = 'I need a 5-slide pitch deck for Brightwell Labs, a seed-stage company making soil sensors for orchards. We raised $2.4m, we have 14 paying farms and we are raising the next round.';
const need = (id: string) => figuresNeeded(findLayout(id)!);

describe('figures a brief gives and a layout needs', () => {
  it('counts what each layout cannot do without', () => {
    expect([need('slide-chart-hero'), need('slide-dark-metric'), need('web-numbers'), need('report-summary'), need('slide-section'), need('slide-card-grid')]).toEqual([3, 1, 3, 2, 0, 0]);
    expect(figuresGiven('Landing page for Juniper Pet Care. Book online, insured walkers, a free meet-and-greet first.')).toBe(0);
    expect(figuresGiven(BRIEF)).toBeGreaterThanOrEqual(2);
  });

  it('names the facts a board makes up and passes the ones it was given', () => {
    expect(factsNotGiven({ title: 'Growers water blind', facts: [{ value: '30%', label: 'of water is wasted' }, { value: '$800', label: 'lost per acre' }] }, BRIEF)).toEqual(['30%', '$800']);
    expect(factsNotGiven({ figure: { value: '14', label: 'paying farms' }, body: 'We raised $2.4 million.' }, BRIEF)).toEqual([]);
    expect(factsNotGiven({ trend: { labels: ['Q1', 'Q2', 'Q3'], values: [3, 6, 9] } }, BRIEF)).toEqual(['the values of trend']);
    expect(factsNotGiven({ trend: { labels: ['Q1', 'Q2'], values: [9, 14] } }, BRIEF)).toEqual([]);
    expect(factsNotGiven({ contact: 'Write to hello@brightwell.example' }, BRIEF)).toEqual(['hello@brightwell.example']);
  });

  it('leaves plain writing alone, down to a one-word brief', () => {
    expect(factsNotGiven({ title: 'Know when to water', steps: ['Book a visit', 'Meet your walker'], step_1: '01' }, 'poster')).toEqual([]);
    expect(factsNotGiven({}, '')).toEqual([]);
  });
});

describe('people and quotations nobody gave', () => {
  it('writes Name for a person who is not in the brief and keeps one who is', () => {
    const people = [{ value: 'Maya Chen', label: 'CEO' }, { value: 'Dana Okafor', label: 'CTO' }];
    expect(onlyGivenPeople({ title: 'Team', people }, 'Our CTO is Dana Okafor.')).toEqual({ title: 'Team', people: [{ value: 'Name', label: 'CEO' }, people[1]] });
    expect(onlyGivenPeople({ title: 'Team' }, '')).toEqual({ title: 'Team' });
  });

  it('finds a quotation layout unfit only when the brief quotes nobody', () => {
    const quote = findLayout('web-quote')!;
    expect(needsQuote(quote, 'Landing page for a dog walker')).toBe(true);
    expect(needsQuote(quote, 'Landing page. A client said they never miss a visit.')).toBe(false);
    expect(needsQuote(findLayout('web-hero')!, 'Landing page')).toBe(false);
  });
});

describe('planning with the brief at hand', () => {
  const plan = (kind: string, layout: string, given?: string) => checkPlan({ kind, title: 'T', boards: [{ name: 'Home', purpose: 'Say why people trust us', layout }] }, { given });

  it('changes a layout that needs more figures than the brief gives, and says so', () => {
    const out = plan('web', 'web-numbers', 'Landing page for a dog walker. Insured walkers.');
    if (!out.ok) throw new Error(out.errors.join());
    expect(figuresNeeded(findLayout(out.plan.boards[0]!.layout)!)).toBe(0);
    expect(out.notes.join(' ')).toContain('needs figures or a quotation the brief does not give');
  });

  it('sets a one-page report that is a few key figures as a page of figures, not of text', () => {
    const brief = 'One-page quarterly report for the board. Q3 deposits up 6%, loan arrears at 2.1%, a new branch opens in March. Keep it plain, A4, one page.';
    const page = (out: ReturnType<typeof plan>) => (out.ok ? out.plan.boards[0]!.layout : out.errors.join());
    expect(page(plan('report', 'report-text', brief))).toBe('report-summary');
    // A brief with a story to tell, one with no figures, and one where nothing is known of the brief keep the text page.
    expect(page(plan('report', 'report-text', `${brief} ${'The board asked how the branch was chosen and we explain it here. '.repeat(10)}`))).toBe('report-text');
    expect(page(plan('report', 'report-text', 'A one-page report on how we chose the new branch.'))).toBe('report-text');
    expect(page(plan('report', 'report-text'))).toBe('report-text');
  });

  it('keeps it when the brief gives them, when there is no brief to read, and for kinds made of figures', () => {
    for (const out of [plan('web', 'web-numbers', '4,500 walks, 320 clients and 12 walkers'), plan('web', 'web-numbers')]) expect(out.ok && out.plan.boards[0]!.layout).toBe('web-numbers');
    const board = plan('dashboard', 'dashboard-overview', 'A dashboard for dispatches');
    expect(board.ok && board.plan.boards[0]!.layout).toBe('dashboard-overview');
    expect(makesClaims('price')).toBe(false);
  });
});
