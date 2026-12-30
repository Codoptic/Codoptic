/**
 * Slide boards drawn in Chromium and checked with the design checks, in four themes: the Problem cards keep every word
 * and fill the slide, the cover's subtitle never runs into its footer, and the dark metric's trend line reads on its ground.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser } from 'playwright';
import { checkDesign } from '../../checks';
import { resolveColour, parseColour, contrastRatio } from '../../checks/colour';
import { closeBrowser, drawBoard, openBrowser } from '../../look/draw';
import { newDesign } from '../../template';
import type { Board, Design, DesignElement, DesignNode, Finding } from '../../types';
import { fillLayout } from '../fill';
import { THEMES } from '../themes';
import type { FillOk } from '../types';
import { fillBoardContent } from '../../agent/fill';
import { measureFilled } from '../../agent/measure-filled';

const FOUR = ['paper-serif', 'terracotta-sand', 'signal-dark', 'night-ink'];
const LAYOUT_RULES = new Set<Finding['rule']>(['clipped', 'overflow', 'outside', 'overlap', 'covered', 'word-split', 'empty-page', 'contrast']);

/** The Problem words exactly as the real run's board showed them (problem-before.png). */
const PROBLEM = {
  title: 'The problem: growers water blind',
  large: 'Growers guess when to water, so most of the water they pay for never reaches the roots of the crop.',
  small_a: 'Dry seasons cost small farms their harvest.',
  small_b: 'Guesswork wastes water and money each season.',
};

/** A board filled the way the product fills one: type that does not fit is stepped down by measuring it first. */
async function faultsOf(layoutId: string, theme: string, content: Record<string, unknown>, browser: Browser | undefined): Promise<{ faults: Finding[]; r: FillOk }> {
  const measured = newDesign('slide-rules', layoutId, 'empty', 0);
  const r = await fillBoardContent({ layout: layoutId, theme, size: 'slide', content }, (f) => measureFilled(measured, f));
  if (!r.ok) throw new Error(r.errors.join(' | '));
  const board: Board = { id: 'board', name: layoutId, page: 'page-1', kind: r.kind, x: 0, y: 0, w: r.w, h: r.h, root: r.root, fluid: r.fluid };
  const design: Design = { ...newDesign('slide-rules', layoutId, 'empty', 0), boards: [board], tokens: r.tokens.map((t) => ({ ...t })) };
  const drawn = await drawBoard(design, 'board', { browser });
  const faults = checkDesign({ design, measured: [drawn.boxes], covers: { board: drawn.covers } }).filter((f) => LAYOUT_RULES.has(f.rule) && f.level === 'fault');
  return { faults, r };
}

describe('slide boards drawn in Chromium', () => {
  let browser: Browser | undefined;
  beforeAll(async () => {
    browser = await openBrowser();
  });
  afterAll(async () => {
    await closeBrowser(browser);
  });

  for (const theme of FOUR) {
    it(`slide-card-grid keeps the Problem words, uses the slide and cuts no text in ${theme}`, async () => {
      const { faults } = await faultsOf('slide-card-grid', theme, { ...PROBLEM }, browser);
      expect(faults.map((f) => `${f.rule}: ${f.text}`)).toEqual([]);
    }, 60_000);

    it(`slide-cover-centre keeps its subtitle clear of its footer when the subtitle is two lines, in ${theme}`, async () => {
      const { faults } = await faultsOf('slide-cover-centre', theme, {
        kicker: 'Brightwell Labs', title: 'Soil sensors for small farms',
        subtitle: 'Seed-stage pitch: sensors that tell growers when the soil is dry, so no water is wasted', meta: 'Seed round, spring 2027, Melbourne',
      }, browser);
      expect(faults.map((f) => `${f.rule}: ${f.text}`)).toEqual([]);
    }, 60_000);
  }
});

/** The stroke colour of the first drawn line in the element tree, as the design wrote it. */
function firstStroke(e: DesignElement | DesignNode): string | undefined {
  if (!('tag' in e)) return undefined;
  if (typeof e.style.stroke === 'string') return e.style.stroke;
  for (const child of e.children) {
    const hit = firstStroke(child);
    if (hit) return hit;
  }
  return undefined;
}

describe('the dark metric trend line reads on its ground in every theme', () => {
  for (const theme of THEMES) {
    it(`${theme.id}: the trend line passes 4.5:1 against the ground`, async () => {
      const r = fillLayout('slide-dark-metric', {
        theme: theme.id, size: 'slide',
        content: { kicker: 'Traction', figure: { value: '+38%', label: 'repeat orders' }, takeaway: 'Repeat orders rose this year.', trend: { kind: 'line', labels: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun'], values: [3, 5, 4, 7, 9, 12] } },
      });
      if (!r.ok) throw new Error(r.errors.join(' | '));
      const stroke = firstStroke(r.root);
      expect(stroke, 'the dark metric draws a trend line').toBeDefined();
      const line = resolveColour(stroke, r.tokens);
      const ground = parseColour(theme.colours.ink);
      expect(line && ground, 'both colours are readable').toBeTruthy();
      expect(contrastRatio(line!, ground!)).toBeGreaterThanOrEqual(4.5);
    });
  }
});
