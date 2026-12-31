/**
 * A section or opening slide: the title sits wholly beside the colour block or wholly on it. A title pulled over the
 * block's edge on a pale box reads as a mistake, so the title has no negative margin and no background of its own.
 */
import { describe, expect, it } from 'vitest';
import type { DesignElement, DesignNode } from '../../types';
import { fillLayout } from '../fill';
import { THEMES } from '../themes';

const isEl = (n: DesignNode): n is DesignElement => 'tag' in n;
const every = (e: DesignElement, out: DesignElement[] = []): DesignElement[] => {
  out.push(e);
  for (const c of e.children) if (isEl(c)) every(c, out);
  return out;
};

describe('colour-edge slide titles sit wholly beside the colour block', () => {
  for (const theme of THEMES.map((t) => t.id)) {
    it(`${theme}: the title has no negative margin and no background, so it does not cross the block's edge`, () => {
      const r = fillLayout('slide-colour-edge', { theme, size: 'slide', content: { kicker: 'Site', title: 'Cost by item', lead: 'Beds cost most.', meta: '' } });
      if (!r.ok) throw new Error(r.errors.join(' | '));
      const title = every(r.root).find((e) => e.children.some((c) => !isEl(c) && c.text.includes('Cost by item')));
      expect(title, 'title element').toBeDefined();
      expect(title!.style['margin-left'] ?? '0').not.toMatch(/^-/);
      expect(title!.style.background).toBeUndefined();
    });
  }
});
