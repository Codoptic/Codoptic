/**
 * A whole web page on one board. The page is the web sections in their order (header, main message, reasons, proof, steps or
 * prices, call to action, footer), each drawn by its own section layout and stacked into one site. Each section's slots carry
 * its prefix (hero_title, prices_rows), so one page holds every section's words without a clash. A section whose required
 * words are not given is left out; the hero is required, because a page needs its main message. Pure.
 */
import { makeCtx } from '../build';
import type { BuildCtx, Layout, SlotSpec, SizeKey } from '../types';
import type { DesignElement, DesignNode } from '../../types';
import { defineLayout, root } from './common';
import { WEB_LAYOUTS } from './web';

const SIZES: SizeKey[] = ['web'];

/** The sections of a page, in order. The prefix names the section's slots on the page. */
export const PAGE_SECTIONS: Array<{ prefix: string; layout: string }> = [
  { prefix: 'nav', layout: 'web-nav' },
  { prefix: 'hero', layout: 'web-hero' },
  { prefix: 'features', layout: 'web-features' },
  { prefix: 'numbers', layout: 'web-numbers' },
  { prefix: 'steps', layout: 'web-steps' },
  { prefix: 'quote', layout: 'web-quote' },
  { prefix: 'prices', layout: 'web-prices' },
  { prefix: 'faq', layout: 'web-faq' },
  { prefix: 'cta', layout: 'web-cta' },
  { prefix: 'footer', layout: 'web-footer' },
];

const byId = new Map(WEB_LAYOUTS.map((l) => [l.id, l]));

/** The section layouts that exist, with their slots. A section missing from the library is skipped. */
function sections(): Array<{ prefix: string; layout: Layout }> {
  return PAGE_SECTIONS.flatMap((s) => {
    const layout = byId.get(s.layout);
    return layout ? [{ prefix: s.prefix, layout }] : [];
  });
}

/** Every section slot on the page: its name carries the section prefix. Only the hero's required slots stay required. */
function pageSlots(): SlotSpec[] {
  return sections().flatMap(({ prefix, layout }) =>
    layout.slots.map((slot): SlotSpec => ({
      ...slot,
      name: `${prefix}_${slot.name}`,
      required: prefix === 'hero' && slot.required,
      hint: `${layout.purpose} ${slot.hint}`,
    } as SlotSpec)),
  );
}

/** The element with its id and name carried under the section prefix, so ids stay unique on the page. */
function prefixed(node: DesignNode, prefix: string): DesignNode {
  if (!('tag' in node)) return node;
  const out: DesignElement = { ...node, id: `${prefix}-${node.id}`, children: node.children.map((c) => prefixed(c, prefix)) };
  if (node.name) out.name = `${prefix}_${node.name}`;
  return out;
}

/** The content and steps one section reads, with the section prefix taken off its slot names. */
function sectionCtx(c: BuildCtx, prefix: string, layout: Layout): BuildCtx {
  const content: Record<string, unknown> = {};
  const steps: Record<string, number> = {};
  for (const slot of layout.slots) {
    const key = `${prefix}_${slot.name}`;
    if (c.content[key] !== undefined) content[slot.name] = c.content[key];
    if (c.steps[key] !== undefined) steps[slot.name] = c.steps[key]!;
  }
  return makeCtx({ theme: c.theme, size: c.size, content, steps, layout });
}

export const WEB_PAGE_LAYOUTS: Layout[] = [
  defineLayout({
    id: 'web-page', family: 'web', sizes: SIZES, defaultSize: 'web', density: 'open',
    purpose: 'A whole web page or site on one board: header, main message, reasons, proof, steps or prices, call to action and footer, in that order.',
    avoidWhen: 'One section of a page is wanted on its own, or the design is a phone screen.',
    slots: pageSlots(),
    build(c) {
      const parts: DesignElement[] = [];
      for (const { prefix, layout } of sections()) {
        const required = layout.slots.filter((s) => s.required).map((s) => `${prefix}_${s.name}`);
        if (!required.every((name) => c.has(name))) continue;
        const built = layout.build(sectionCtx(c, prefix, layout));
        parts.push(prefixed(built, prefix) as DesignElement);
      }
      return root(c, parts, { pad: 0 });
    },
  }),
];
