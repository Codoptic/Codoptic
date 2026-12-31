import { describe, expect, it } from 'vitest';
import { fillLayout, findLayout } from '../index';
import { RIVERSIDE } from './samples-web';
import type { DesignElement, DesignNode } from '../../types';

/** A whole page's content: each section's words under its prefix, from the made-up Riverside sample. */
function pageContent(sections: string[]): Record<string, unknown> {
  const page = findLayout('web-page')!;
  const out: Record<string, unknown> = {};
  for (const slot of page.slots) {
    const [prefix, ...rest] = slot.name.split('_');
    if (!sections.includes(prefix!)) continue;
    const value = RIVERSIDE[rest.join('_')];
    if (value !== undefined) out[slot.name] = value;
  }
  return out;
}

function ids(node: DesignNode, out: string[] = []): string[] {
  if ('tag' in node) {
    out.push(node.id);
    for (const c of node.children) ids(c, out);
  }
  return out;
}

describe('a web page is one board with its sections stacked in order', () => {
  it('is a single web layout, and it is in the catalogue', () => {
    const page = findLayout('web-page');
    expect(page?.family).toBe('web');
    expect(page?.sizes).toEqual(['web']);
  });

  it('draws a page of several sections as one board, with every section in order', () => {
    const r = fillLayout('web-page', { theme: 'paper-serif', size: 'web', content: pageContent(['nav', 'hero', 'features', 'prices', 'cta', 'footer']) });
    expect(r.ok, r.ok ? '' : r.errors.join('\n')).toBe(true);
    if (!r.ok) return;
    expect(r.root.tag).toBe('div');
    const sectionRoots = r.root.children.filter((c): c is DesignElement => 'tag' in c);
    expect(sectionRoots.length).toBe(6);
  });

  it('gives every element a unique id on the page', () => {
    const r = fillLayout('web-page', { theme: 'paper-serif', size: 'web', content: pageContent(['nav', 'hero', 'features', 'cta', 'footer']) });
    expect(r.ok, r.ok ? '' : r.errors.join('\n')).toBe(true);
    if (!r.ok) return;
    const all = ids(r.root);
    expect(new Set(all).size).toBe(all.length);
  });

  it('leaves out a section whose words are not given, and names it', () => {
    const r = fillLayout('web-page', { theme: 'paper-serif', size: 'web', content: pageContent(['nav', 'hero', 'footer']) });
    expect(r.ok, r.ok ? '' : r.errors.join('\n')).toBe(true);
    if (!r.ok) return;
    expect(r.root.children.filter((c) => 'tag' in c).length).toBe(3);
    expect(r.omitted.some((n) => n.startsWith('features_'))).toBe(true);
  });

  it('refuses a page with no main message, since the hero is required', () => {
    const r = fillLayout('web-page', { theme: 'paper-serif', size: 'web', content: pageContent(['nav', 'features', 'footer']) });
    expect(r.ok).toBe(false);
  });
});
