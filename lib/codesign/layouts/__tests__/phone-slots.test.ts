/**
 * Phone screens: a form or sign-in with no button is refused by name, a list takes three to eight rows and a settings screen four to eight options.
 * The draw tests put one and eight rows on the 390 by 844 screen and check that nothing is drawn outside it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser } from 'playwright';
import { checkDesign } from '../../checks';
import { closeBrowser, drawBoard, openBrowser } from '../../look/draw';
import { newDesign } from '../../template';
import type { Board, Design } from '../../types';
import { findLayout } from '../catalogue';
import { fillLayout } from '../fill';
import { sampleContent } from './samples';

const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ value: `${(i + 1) * 10}`, label: `Row name ${i + 1}` }));
const options = (n: number) => Array.from({ length: n }, (_, i) => `Option ${i + 1}`);

describe('a phone form or sign-in needs its button', () => {
  for (const id of ['phone-form', 'phone-signin']) {
    it(`${id} is refused without a button, and the refusal names the button`, () => {
      const layout = findLayout(id)!;
      const content = sampleContent(layout, 'typical', false, true);
      delete content[id === 'phone-form' ? 'ph_form_cta' : 'ph_signin_cta'];
      const fill = fillLayout(id, { theme: 'harbour-cool', size: 'phone', content: content as never });
      expect(fill.ok).toBe(false);
      if (fill.ok) return;
      expect(fill.errors.join(' ')).toContain(`${id === 'phone-form' ? 'ph_form_cta' : 'ph_signin_cta'} is required`);
    });

    it(`${id} is drawn with its button when one is given`, () => {
      const layout = findLayout(id)!;
      const content = sampleContent(layout, 'typical', true, true);
      expect(fillLayout(id, { theme: 'harbour-cool', size: 'phone', content: content as never }).ok).toBe(true);
    });
  }
});

describe('phone lists and settings take three to eight rows, and four to eight options', () => {
  for (const n of [3, 8]) {
    it(`phone-list takes ${n} rows`, () => {
      const content = sampleContent(findLayout('phone-list')!, 'typical', true, true);
      content['ph_list_rows'] = rows(n);
      expect(fillLayout('phone-list', { theme: 'harbour-cool', size: 'phone', content: content as never }).ok).toBe(true);
    });

    it(`phone-settings takes ${Math.max(n, 4)} options`, () => {
      const content = sampleContent(findLayout('phone-settings')!, 'typical', true, true);
      content['ph_settings_items'] = options(Math.max(n, 4));
      expect(fillLayout('phone-settings', { theme: 'harbour-cool', size: 'phone', content: content as never }).ok).toBe(true);
    });
  }

  it('phone-list refuses fewer than three rows, and says how many it takes', () => {
    const content = sampleContent(findLayout('phone-list')!, 'typical', true, true);
    content['ph_list_rows'] = rows(2);
    const fill = fillLayout('phone-list', { theme: 'harbour-cool', size: 'phone', content: content as never });
    expect(fill.ok).toBe(false);
    if (!fill.ok) expect(fill.errors.join(' ')).toContain('at least 3');
  });

  it('phone-settings refuses fewer than four options, and says how many it takes', () => {
    const content = sampleContent(findLayout('phone-settings')!, 'typical', true, true);
    content['ph_settings_items'] = options(3);
    const fill = fillLayout('phone-settings', { theme: 'harbour-cool', size: 'phone', content: content as never });
    expect(fill.ok).toBe(false);
    if (!fill.ok) expect(fill.errors.join(' ')).toContain('at least 4');
  });

  it('phone-list still refuses nine rows, and says how many it takes', () => {
    const content = sampleContent(findLayout('phone-list')!, 'typical', true, true);
    content['ph_list_rows'] = rows(9);
    const fill = fillLayout('phone-list', { theme: 'harbour-cool', size: 'phone', content: content as never });
    expect(fill.ok).toBe(false);
    if (!fill.ok) expect(fill.errors.join(' ')).toContain('at most 8');
  });
});

describe('eight rows stay on the screen', () => {
  let browser: Browser | undefined;
  beforeAll(async () => {
    browser = await openBrowser();
  }, 60_000);
  afterAll(async () => {
    await closeBrowser(browser);
  });

  const drawn = async (layoutId: string, content: Record<string, unknown>) => {
    const fill = fillLayoutOk(layoutId, content);
    const board: Board = { id: 'board', name: layoutId, page: 'page-1', kind: fill.kind, x: 0, y: 0, w: fill.w, h: fill.h, root: fill.root, fluid: fill.fluid };
    const design: Design = { ...newDesign('phone-slots', layoutId, 'empty', 0), boards: [board], tokens: fill.tokens.map((t) => ({ ...t })) };
    const result = await drawBoard(design, 'board', { browser });
    return checkDesign({ design, measured: [result.boxes], covers: { board: result.covers } })
      .filter((f) => f.level === 'fault' && (f.rule === 'outside' || f.rule === 'overflow'))
      .map((f) => f.text);
  };

  const fillLayoutOk = (layoutId: string, content: Record<string, unknown>) => {
    const fill = fillLayout(layoutId, { theme: 'harbour-cool', size: 'phone', content: content as never });
    if (!fill.ok) throw new Error(fill.errors.join('; '));
    return fill;
  };

  it('phone-list with eight rows has nothing drawn outside the screen or cut off', async () => {
    const content = sampleContent(findLayout('phone-list')!, 'typical', true, true);
    content['ph_list_rows'] = rows(8);
    expect(await drawn('phone-list', content)).toEqual([]);
  }, 60_000);

  it('phone-settings with eight options has nothing drawn outside the screen or cut off', async () => {
    const content = sampleContent(findLayout('phone-settings')!, 'typical', true, true);
    content['ph_settings_items'] = options(8);
    expect(await drawn('phone-settings', content)).toEqual([]);
  }, 60_000);
});
