import { describe, expect, it } from 'vitest';
import { readHtml } from '../html';
import type { DesignElement, DesignNode } from '../types';

const texts = (n: DesignNode): string[] => ('tag' in n ? n.children.flatMap(texts) : [n.text]);

describe('entities are decoded once, when the text is read', () => {
  it('turns named and numeric entities into characters', () => {
    const { root } = readHtml('<div><a>Buy tickets &rarr;</a><p>Sun &mdash; Mon &#8211; Tue &#x2026;</p></div>');
    expect(texts(root).join('|')).toBe('Buy tickets \u2192|Sun \u2014 Mon \u2013 Tue \u2026');
  });

  it('does not decode twice: an encoded ampersand stays as written text', () => {
    const { root } = readHtml('<p>Tom &amp;rarr; Jerry</p>');
    expect(texts(root).join('')).toBe('Tom &rarr; Jerry');
  });
});

export type { DesignElement };
