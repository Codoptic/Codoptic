import { describe, expect, it } from 'vitest';
import { fitToPhone } from '../build';

describe('the web page on a phone', () => {
  it('adds a viewport tag and a width rule for each board, inside the head', () => {
    const out = fitToPhone('<!doctype html><html><head><title>x</title></head><body><section data-board="b"></section></body></html>');
    expect(out).toContain('<meta name="viewport" content="width=device-width, initial-scale=1">');
    expect(out).toContain('@media (max-width: 800px){section[data-board],section[data-board] > :first-child{width:100%!important;max-width:100%!important}}');
    expect(out.indexOf('<style>')).toBeLessThan(out.indexOf('</head>'));
    expect(out).toContain('<section data-board="b"></section>');
  });

  it('gives each element a real id so an in-page link can reach it', () => {
    const out = fitToPhone('<head></head><body><section data-cid="menu" style="x"><h2 data-cid="menu-title">Menu</h2></section></body>');
    expect(out).toContain('<section id="menu" data-cid="menu" style="x">');
    expect(out).toContain('<h2 id="menu-title" data-cid="menu-title">');
  });
});
