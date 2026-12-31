import { describe, expect, it } from 'vitest';
import { designHtml, withElementIds } from '../html';
import { reflowCss } from '../reflow';
import { buildSample } from '../../samples/build';
import { SAMPLES } from '../../samples';
import type { Design } from '../../types';

const landing = buildSample(SAMPLES.find((s) => s.id === 'landing')!).design;

describe('the written web page', () => {
  it('has a real id next to every data-cid, so an in-page link can reach it', () => {
    const out = designHtml(landing, [landing.boards[0]!.id]);
    expect(out).toContain('<div id="ld-links" data-cid="ld-links"');
    expect(out).toContain('<a id="ld-l2" data-cid="ld-l2" style=');
    const tags = out.match(/<[a-z][^>]*data-cid="[^"]*"[^>]*>/g) ?? [];
    expect(tags.length).toBeGreaterThan(20);
    expect(tags.every((t) => / id="/.test(t))).toBe(true);
  });

  it('gives an id to a bare data-cid and leaves other attributes alone', () => {
    expect(withElementIds('<p data-cid="x-1" style="a:b">Hi</p>')).toBe('<p id="x-1" data-cid="x-1" style="a:b">Hi</p>');
  });

  it('is one column on a phone: viewport tag, width rules, 16 px text and 44 px buttons', () => {
    const out = designHtml(landing, [landing.boards[0]!.id]);
    expect(out).toContain('<meta name="viewport" content="width=device-width, initial-scale=1">');
    expect(out).toContain('<section data-board="b1" data-web="" style="position:relative;overflow:hidden;width:100%;">');
    expect(out).toContain('@media (max-width: 600px){');
    expect(out).toContain('section[data-web] [style*="display:flex"]{flex-direction:column!important');
    expect(out).toContain('section[data-web] a,section[data-web] button{min-height:44px!important');
    expect(out).toContain('section[data-web] [style*="font-size:14px"]');
    expect(out).toContain('{font-size:16px!important}');
    expect(out.indexOf('<style>:root')).toBeGreaterThan(out.indexOf('<title>'));
  });

  it('adds no phone rules to a deck of fixed-size slides', () => {
    const deck: Design = { ...landing, boards: landing.boards.map((b) => ({ ...b, fluid: false })) };
    const out = designHtml(deck, [deck.boards[0]!.id]);
    expect(out).not.toContain('data-web');
    expect(out).not.toContain('viewport');
    expect(out).not.toContain('max-width: 600px');
  });

  it('builds the phone rules for any scope', () => {
    expect(reflowCss('body')).toContain('body [style*="display:flex"]{flex-direction:column!important');
  });
});
