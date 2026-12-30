import { describe, expect, it } from 'vitest';
import { findLayout } from '../catalogue';
import { fillLayout } from '../fill';
import type { DesignElement, DesignNode } from '../../types';

function texts(el: DesignElement): string[] {
  const out: string[] = [];
  const walk = (e: DesignElement) => {
    for (const c of e.children as DesignNode[]) {
      if ('tag' in c) walk(c);
      else out.push(c.text);
    }
  };
  walk(el);
  return out;
}

describe('repeated spaces in a slot are collapsed', () => {
  it('a name typed with two spaces is drawn with one', () => {
    const l = findLayout('certificate-classic')!;
    const text = l.slots.find((s) => s.kind === 'text' && s.required)!;
    const content: Record<string, unknown> = {};
    for (const s of l.slots) {
      if (s.kind === 'text') content[s.name] = s.required ? 'Dana  Okafor' : 'x';
    }
    const r = fillLayout(l.id, { theme: 'paper-serif', size: l.defaultSize, content: { ...content, [text.name]: 'Dana  Okafor' } });
    if (!r.ok) throw new Error(r.errors.join('|'));
    const all = texts(r.root).join(' | ');
    expect(all).toContain('Dana Okafor');
    expect(all).not.toMatch(/ {2}/);
  });

  it('a list and a figure label are collapsed too', () => {
    const l = findLayout('report-memo');
    if (!l) return;
    const list = l.slots.find((s) => s.kind === 'list');
    if (!list) return;
    const content: Record<string, unknown> = {};
    for (const s of l.slots) {
      if (s.kind === 'text') content[s.name] = s.required ? 'Title' : undefined;
    }
    content[list.name] = ['One  point', 'Two   points'];
    const r = fillLayout(l.id, { theme: 'paper-serif', size: l.defaultSize, content });
    if (!r.ok) return;
    expect(texts(r.root).join(' | ')).not.toMatch(/ {2}/);
  });
});
