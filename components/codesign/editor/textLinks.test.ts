import { describe, expect, it } from 'vitest';
import type { DesignElement } from '@/lib/codesign/types';
import { checkLink, linkOf, withLink } from './textLinks';

const words: DesignElement = { id: 'title', tag: 'h1', style: { 'font-size': '28px' }, children: [{ text: 'Coffee subscription' }] } as unknown as DesignElement;

describe('checkLink', () => {
  it('accepts a board or element inside the design', () => {
    expect(checkLink('#board-checkout')).toEqual({ ok: true, href: '#board-checkout' });
    expect(checkLink('  #pay  ')).toEqual({ ok: true, href: '#pay' });
  });

  it('refuses script, data and other code addresses whatever the case', () => {
    for (const bad of ['javascript:alert(1)', 'JavaScript:alert(1)', ' data:text/html,hi', 'vbscript:x', 'file:///etc/passwd']) {
      const r = checkLink(bad);
      expect(r.ok).toBe(false);
    }
  });

  it('says outside web and mail addresses are not allowed yet, rather than sending them', () => {
    const r = checkLink('https://example.com');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/outside addresses/i);
    expect(checkLink('mailto:hi@example.com').ok).toBe(false);
  });

  it('asks for a link when the box is empty or is plain words', () => {
    expect(checkLink('   ').ok).toBe(false);
    expect(checkLink('checkout').ok).toBe(false);
  });
});

describe('withLink', () => {
  it('wraps the words of the element in one link, keeping the element and its style', () => {
    const linked = withLink(words, '#checkout');
    expect(linked.tag).toBe('h1');
    expect(linked.style).toEqual(words.style);
    expect(linked.id).toBe('title');
    expect(linkOf(linked)).toBe('#checkout');
    const link = linked.children[0] as DesignElement;
    expect(link.tag).toBe('a');
    expect(link.children).toEqual(words.children);
  });

  it('changes the address of a link that is already there', () => {
    const once = withLink(words, '#a');
    const twice = withLink(once, '#b');
    expect(linkOf(twice)).toBe('#b');
    expect(twice.children).toHaveLength(1);
  });

  it('removes the link and puts the words back as they were', () => {
    const removed = withLink(withLink(words, '#a'), null);
    expect(linkOf(removed)).toBeNull();
    expect(removed.children).toEqual(words.children);
    expect(removed.tag).toBe('h1');
  });

  it('reads a text element that is itself a link as linked', () => {
    const el = { ...words, tag: 'a', attrs: { href: '#x' } } as unknown as DesignElement;
    expect(linkOf(el)).toBe('#x');
  });
});
