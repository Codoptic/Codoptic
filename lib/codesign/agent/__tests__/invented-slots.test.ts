import { describe, expect, it } from 'vitest';
import type { Board, Design, DesignElement } from '../../types';
import { inventedFacts } from '../invented';

const el = (id: string, name: string, text: string): DesignElement => ({ id, tag: 'p', name, style: {}, children: [{ text }] });

function design(children: DesignElement[]): Design {
  const board: Board = { id: 'b1', name: 'Team', page: 'p1', kind: 'screen', x: 0, y: 0, w: 390, h: 844, root: { id: 'root', tag: 'div', style: {}, children } };
  return { format: 1, id: 'd1', title: 'Demo', revision: 1, pages: [{ id: 'p1', name: 'Page 1' }], boards: [board], notes: [], tokens: [], tweaks: [], states: {}, components: [], comments: [], assets: {}, createdAt: 0, updatedAt: 0 } as Design;
}

const flagged = (d: Design, given: string) => inventedFacts(d, given).flatMap((s) => s.elementId);

describe('a slot whose role is a person, price, time or date is a sample unless the person gave the words', () => {
  it('flags an invented name and role on a team slide', () => {
    const d = design([el('n1', 'person', 'Sam Chen, CEO'), el('n2', 'role', 'Maya Patel, CTO')]);
    expect(flagged(d, 'Our team is growing and we need a site')).toEqual(['n1', 'n2']);
  });

  it('flags an invented price and time on a phone screen', () => {
    const d = design([el('p1', 'fare', '$3.50'), el('p2', 'time', '14:25')]);
    expect(flagged(d, 'A bus app for Ballarat')).toEqual(['p1', 'p2']);
  });

  it('flags a customer quotation written by the model', () => {
    const d = design([el('q1', 'quote', 'It saved our team hours every week.')]);
    expect(flagged(d, 'We sell garden tools')).toEqual(['q1']);
  });

  it('does not flag a name, date or price the person gave', () => {
    const d = design([el('n1', 'person', 'Dana Okafor'), el('d1', 'date', '4 May'), el('p1', 'price', '$45')]);
    expect(flagged(d, 'Dana Okafor runs the shop; the sale starts 4 May at $45')).toEqual([]);
  });

  it('does not flag the visible placeholders Name and Role', () => {
    const d = design([el('n1', 'person', 'Name'), el('n2', 'role', 'Role')]);
    expect(flagged(d, 'Our team is growing')).toEqual([]);
  });

  it('names a person left to fill in, and lets a line pulled from the board or a call to action be set as a quotation', () => {
    const quote = (id: string, name: string, text: string): DesignElement => ({ ...el(id, name, text), tag: 'blockquote' });
    const said = inventedFacts(design([el('n1', 'person_0_name', 'Name')]), 'Our team is growing');
    expect(said.map((s) => s.facts[0]!.shown)).toEqual(['the names to fill in']);
    const page = [el('b1', 'body', 'Deposits grew this quarter on the back of member trust in every branch.'), quote('q1', 'pull', 'Deposits grew this quarter on the back of member trust.'), quote('a1', 'action', 'Expand our sensor manufacturing')];
    expect(flagged(design(page), 'A quarterly report')).toEqual([]);
    expect(flagged(design([quote('q2', 'pull', 'It changed how we work every day.')]), 'A quarterly report')).toEqual(['q2']);
  });

  it('flags a made-up single digit on a chart, and keeps the given one', () => {
    const chart: DesignElement = { id: 'chart', tag: 'div', name: 'chart', style: {}, children: [el('v0', 'chart-value-0', '2'), el('v1', 'chart-value-1', '14')] };
    const step = el('n', 'step_number', '2');
    const board: Board = { id: 'b', name: 'Traction', page: 'p', kind: 'slide', x: 0, y: 0, w: 1280, h: 720, root: { id: 'r', tag: 'div', style: {}, children: [chart, step] } };
    expect(flagged({ boards: [board] } as unknown as Design, 'We have 14 paying farms')).toEqual(['v0']);
  });
});
