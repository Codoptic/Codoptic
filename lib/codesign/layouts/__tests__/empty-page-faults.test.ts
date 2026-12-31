/**
 * The empty-page rule on fixed geometry, so it does not depend on the current layouts: each fixture reproduces the blank
 * band of a fault seen on a real board (a dashboard with its lower part blank, a one-page report with a blank lower third,
 * price rows 200 px apart, a certificate with an empty middle and a small name, a phone screen with one number and then
 * nothing, a story with an empty top half). The rule must flag each one. Good boards and a poster that may breathe must pass.
 */
import { describe, expect, it } from 'vitest';
import { checkDesign } from '../../checks';
import { newDesign } from '../../template';
import type { Board, BoardBoxes, BoardKind, Design, DesignElement, Finding } from '../../types';

interface Item { id: string; text: string; x: number; y: number; w: number; h: number }

function boardOf(kind: BoardKind, w: number, h: number, items: Item[]): { design: Design; measured: BoardBoxes[] } {
  const root: DesignElement = {
    id: 'root', tag: 'div', style: {}, children: items.map((i) => ({ id: i.id, tag: 'p', style: {}, children: [{ text: i.text }] })),
  };
  const board: Board = { id: 'board', name: 'fixture', page: 'page-1', kind, x: 0, y: 0, w, h, root };
  const design: Design = { ...newDesign('fixture', 'fixture', 'empty', 0), boards: [board], tokens: [] };
  const boxes: BoardBoxes['boxes'] = { root: { x: 0, y: 0, w, h, scrollW: w, scrollH: h } };
  for (const i of items) boxes[i.id] = { x: i.x, y: i.y, w: i.w, h: i.h, scrollW: i.w, scrollH: i.h, size: Math.min(i.h, 40) };
  return { design, measured: [{ board: 'board', revision: 1, boxes }] };
}

function emptyPageFindings(kind: BoardKind, w: number, h: number, items: Item[]): Finding[] {
  const { design, measured } = boardOf(kind, w, h, items);
  return checkDesign({ design, measured }).filter((f) => f.rule === 'empty-page');
}

describe('empty page: fixtures of today\u2019s faults are flagged', () => {
  it('dashboard: charts end at 510 px of a 900 px screen, so the lower 43% is blank', () => {
    const found = emptyPageFindings('screen', 1440, 900, [
      { id: 't', text: 'Warehouse dashboard', x: 96, y: 40, w: 600, h: 50 },
      { id: 'k', text: '124 orders today', x: 96, y: 110, w: 1248, h: 130 },
      { id: 'c', text: 'Dispatches per hour', x: 96, y: 262, w: 1248, h: 248 },
    ]);
    expect(found.length).toBe(1);
  });

  it('one-page report: content stops at 750 px of 1123, a blank lower third', () => {
    const found = emptyPageFindings('document', 794, 1123, [
      { id: 't', text: 'Quarterly report', x: 56, y: 60, w: 680, h: 40 },
      { id: 'p', text: 'A short paragraph about the quarter.', x: 56, y: 140, w: 682, h: 610 },
      { id: 'f', text: 'Page 2', x: 56, y: 752, w: 100, h: 20 },
    ]);
    expect(found.length).toBe(1);
  });

  it('price list: three rows 200 px apart on an A4 page', () => {
    const found = emptyPageFindings('document', 794, 1123, [
      { id: 'a', text: 'Business cards $45 per 100', x: 56, y: 170, w: 682, h: 22 },
      { id: 'b', text: 'Flyers $60 per 100', x: 56, y: 430, w: 682, h: 22 },
      { id: 'c', text: 'Banners $120 per item', x: 56, y: 695, w: 682, h: 22 },
    ]);
    expect(found.length).toBe(1);
  });

  it('certificate: title at the top, a small name, and an empty middle', () => {
    const found = emptyPageFindings('document', 1123, 794, [
      { id: 't', text: 'Certificate of Completion', x: 300, y: 90, w: 520, h: 34 },
      { id: 'n', text: 'Dana Okafor', x: 400, y: 360, w: 320, h: 48 },
      { id: 'd', text: '4 May', x: 60, y: 700, w: 200, h: 20 },
    ]);
    expect(found.length).toBe(1);
  });

  it('phone screen: a number at the top and nothing until the button', () => {
    const found = emptyPageFindings('screen', 390, 844, [
      { id: 'h', text: 'Ride in progress', x: 24, y: 60, w: 200, h: 26 },
      { id: 'n', text: '14:25', x: 24, y: 120, w: 170, h: 60 },
      { id: 'b', text: 'Pause Ride', x: 24, y: 680, w: 342, h: 56 },
    ]);
    expect(found.length).toBe(1);
  });

  it('story: the top half is empty and the words start at 1000 px of 1920', () => {
    const found = emptyPageFindings('social', 1080, 1920, [
      { id: 'q', text: 'Ten years of safe rides', x: 88, y: 1000, w: 904, h: 300 },
      { id: 'a', text: 'Ashgrove Safety Course', x: 88, y: 1400, w: 904, h: 40 },
    ]);
    expect(found.length).toBe(1);
  });
});

describe('empty page: boards that are filled, or may breathe, pass', () => {
  it('a slide with its content spread down the board passes', () => {
    expect(emptyPageFindings('slide', 1280, 720, [
      { id: 't', text: 'Orchard irrigation', x: 72, y: 72, w: 900, h: 80 },
      { id: 'b1', text: 'Water costs rise every year.', x: 72, y: 230, w: 900, h: 60 },
      { id: 'b2', text: 'Yields fall in dry seasons.', x: 72, y: 330, w: 900, h: 60 },
      { id: 'b3', text: 'Growers pay for pumps.', x: 72, y: 430, w: 900, h: 60 },
      { id: 'b4', text: 'Drip lines cut the bill.', x: 72, y: 530, w: 900, h: 60 },
      { id: 'f', text: 'Source: survey', x: 72, y: 660, w: 300, h: 24 },
    ])).toEqual([]);
  });

  it('a poster may leave a band of up to a third of its height empty', () => {
    expect(emptyPageFindings('poster', 1080, 1528, [
      { id: 't', text: 'Jazz night', x: 90, y: 90, w: 900, h: 300 },
      { id: 'd', text: 'Friday 12 June', x: 90, y: 760, w: 900, h: 120 },
      { id: 'v', text: 'Riverside Hall', x: 90, y: 1300, w: 900, h: 80 },
    ])).toEqual([]);
  });
});
