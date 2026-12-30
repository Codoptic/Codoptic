import { describe, expect, it } from 'vitest';
import { HtmlError, readHtml, writeHtml } from '../html';
import { LIMITS } from '../ops';
import type { DesignElement, DesignNode } from '../types';

const PREFIX = 't-';
const read = (html: string, previous?: DesignElement) => readHtml(html, { idPrefix: PREFIX, previous });

/** Strings that must never come out of a read and then a write. */
const FORBIDDEN = [/<script/i, /<iframe/i, /<object/i, /<embed/i, /<meta/i, /<link/i, /<base/i, /javascript:/i, /\bon[a-z]+=/i, /url\s*\(/i, /expression\(/i, /@import/i, /https?:/i, /data:/i, /<style/i];

function expectSafe(html: string) {
  const result = read(html);
  const out = writeHtml(result.root);
  for (const pattern of FORBIDDEN) expect(out, `${pattern} in ${out}`).not.toMatch(pattern);
  return result;
}

describe('readHtml: hostile input (drops and reports, never passes)', () => {
  const hostile: Array<[string, string]> = [
    ['script element', '<div><script>alert(1)</script><p>Hi</p></div>'],
    ['upper-case script', '<DIV><SCRIPT>alert(1)</SCRIPT><p>Hi</p></DIV>'],
    ['script with attributes', '<div><script type="text/javascript" src="https://x.test/a.js"></script></div>'],
    ['iframe with srcdoc', '<div><iframe srcdoc="<script>alert(1)</script>"></iframe></div>'],
    ['frameset', '<frameset><frame src="https://x.test"></frameset>'],
    ['object data', '<div><object data="https://x.test/a.swf"></object></div>'],
    ['embed', '<div><embed src="https://x.test/a.pdf"></div>'],
    ['onclick attribute', '<button onclick="steal()">Go</button>'],
    ['onerror on an image', '<img src="asset:a1" onerror="x()">'],
    ['onload on an svg', '<svg onload="x()"><rect width="1" height="1"></rect></svg>'],
    ['javascript href', '<a href="javascript:alert(1)">x</a>'],
    ['entity-encoded javascript href', '<a href="&#106;avascript:alert(1)">x</a>'],
    ['protocol-relative href', '<a href="//x.test/page">x</a>'],
    ['outside image', '<img src="https://x.test/a.png" alt="A">'],
    ['data image', '<img src="data:image/svg+xml;base64,PHN2Zz4=" alt="A">'],
    ['path traversal in asset', '<img src="asset:../secret">'],
    ['style url', '<div style="background: url(https://x.test/a.png)">x</div>'],
    ['style with injected second declaration', '<div style="color: red; background: url(//x.test/a)">x</div>'],
    ['style expression', '<div style="width: expression(alert(1))">x</div>'],
    ['style import in a block', '<style>@import url(https://x.test/a.css);</style><p>x</p>'],
    ['style block with url', '<style>.a { background-image: url(https://x.test/a.png) }</style><p class="a">x</p>'],
    ['style block with a complex selector', '<style>div p, a:hover { color: red }</style><p>x</p>'],
    ['style block with media query', '<style>@media print { .a { color: red } }</style><p class="a">x</p>'],
    ['custom property definition', '<div style="--x: red; color: var(--x)">x</div>'],
    ['css with a comment break', '<div style="color: red/*; background: url(x)*/">x</div>'],
    ['meta refresh', '<meta http-equiv="refresh" content="0;url=https://x.test"><p>x</p>'],
    ['base href', '<base href="https://x.test/"><p><a href="#a">x</a></p>'],
    ['link stylesheet', '<link rel="stylesheet" href="https://x.test/a.css"><p>x</p>'],
    ['use with external reference', '<svg><use href="https://x.test/sprite.svg#a"></use></svg>'],
    ['form action outside', '<form action="https://x.test/collect"><input name="q"></form>'],
    ['template with script', '<template><script>x()</script></template><p>x</p>'],
    ['noscript content', '<noscript><img src="https://x.test/pixel.gif"></noscript><p>x</p>'],
    ['html comment hiding a script', '<!-- <script>x()</script> --><p>x</p>'],
    ['cdata or processing instruction', '<?xml version="1.0"?><![CDATA[<script>x()</script>]]><p>x</p>'],
    ['unterminated script at end of input', '<p>x</p><script>alert(1)'],
    ['script split by a broken tag', '<scr<script>ipt>x()</script>'],
    ['unterminated attribute quote', '<a href="https://x.test>link</a>'],
    ['stray closing tags', '</div></span><p>x</p></table>'],
    ['unknown custom tag', '<x-widget onmouseover="y()"><p>x</p></x-widget>'],
    ['math tag', '<math><mi>x</mi></math>'],
    ['event attribute in svg child', '<svg><path d="M0 0" onmouseover="x()"></path></svg>'],
  ];

  it.each(hostile)('%s', (_name, html) => {
    const result = expectSafe(html);
    expect(result.root.tag).toBeTruthy();
  });

  it('reports the dropped pieces with a plain reason', () => {
    const result = read('<div><script>alert(1)</script><button onclick="x()" style="background:url(https://x.test/a)">Go</button></div>');
    const reasons = result.dropped.map((d) => d.reason).join(' | ');
    expect(reasons).toMatch(/Scripts are not allowed/);
    expect(reasons).toMatch(/Event attributes are not allowed/);
    expect(reasons).toMatch(/Outside addresses/);
  });

  it('keeps the words of an unknown wrapper tag', () => {
    const result = read('<x-widget><p>Kept words</p></x-widget>');
    const text = writeHtml(result.root);
    expect(text).toContain('Kept words');
    expect(text).not.toContain('x-widget');
  });

  it('keeps a safe internal link and a picture from the host', () => {
    const result = read('<a href="#pricing">Prices</a><img src="asset:logo1" alt="Logo">');
    const out = writeHtml(result.root);
    expect(out).toContain('href="#pricing"');
    expect(out).toContain('src="asset:logo1"');
  });

  it('a picture address the host supplies is written in its place', () => {
    const result = read('<img src="asset:logo1" alt="Logo">');
    const out = writeHtml(result.root, { asset: (id) => (id === 'logo1' ? 'blob:preview/logo1' : undefined) });
    expect(out).toContain('src="blob:preview/logo1"');
  });

  it('refuses HTML over the size limit with a plain error', () => {
    expect(() => readHtml('x'.repeat(2_000_001))).toThrow(HtmlError);
  });

  it('caps nesting and element count, reporting what was left out', () => {
    let deep = '<span>leaf</span>';
    for (let i = 0; i < LIMITS.depth + 5; i++) deep = `<div>${deep}</div>`;
    const deepResult = read(deep);
    expect(deepResult.dropped.some((d) => /nest at most/.test(d.reason))).toBe(true);
    const wide = `<div>${'<span>x</span>'.repeat(LIMITS.elementsPerBoard + 50)}</div>`;
    const wideResult = read(wide);
    expect(wideResult.dropped.some((d) => /at most 2,000 elements/.test(d.reason))).toBe(true);
    expect(wideResult.root.children.length).toBeLessThanOrEqual(LIMITS.elementsPerBoard);
  });
});

describe('readHtml: forgiving reading', () => {
  it('closes tags that were left open', () => {
    const result = read('<div><p>Hello<span>World');
    expect(writeHtml(result.root)).toMatch(/<p data-cid="[^"]+">Hello<span data-cid="[^"]+">World<\/span><\/p>/);
  });

  it('ignores stray closing tags', () => {
    const result = read('<div><p>One</p></span></div>');
    expect(result.root.children).toHaveLength(1);
  });

  it('folds simple class rules into each element’s own style, with inline style winning', () => {
    const result = read('<style>.hero { color: red; font-size: 20px } .hero { font-size: 24px }</style><h1 class="hero" style="color: blue">Hi</h1>');
    const h1 = result.root as DesignElement;
    expect(h1.tag).toBe('h1');
    expect(h1.style).toEqual({ 'font-size': '24px', color: 'blue' });
    expect(h1.attrs).toBeUndefined();
    expect(writeHtml(h1)).not.toContain('class');
  });

  it('keeps the id of an element that has a data-cid', () => {
    const result = read('<div data-cid="hero-1"><p data-cid="words">Hi</p></div>');
    expect(result.root.id).toBe('hero-1');
    expect((result.root.children[0] as DesignElement).id).toBe('words');
  });

  it('gives a fresh id where a data-cid repeats or is not valid', () => {
    const result = read('<div data-cid="same"><p data-cid="same">A</p><p data-cid="../bad">B</p></div>');
    const ids = [result.root.id, ...(result.root.children.filter((c) => 'tag' in c) as DesignElement[]).map((c) => c.id)];
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids[0]).toBe('same');
    expect(ids).not.toContain('../bad');
  });

  it('wraps several top-level elements in one root', () => {
    const result = read('<p>One</p><p>Two</p>');
    expect(result.root.tag).toBe('div');
    expect(result.root.children).toHaveLength(2);
  });

  it('decodes entities in words and writes them back safely', () => {
    const result = read('<p>Tom &amp; Jerry &lt;3 &#169;</p>');
    const p = result.root as DesignElement;
    expect(p.children[0]).toEqual({ text: 'Tom & Jerry <3 ©' });
    expect(writeHtml(p)).toContain('Tom &amp; Jerry &lt;3 ©');
  });

  it('reads an empty input as an empty root', () => {
    const result = read('');
    expect(result.root).toMatchObject({ tag: 'div', children: [] });
  });
});

describe('rewriting keeps identity', () => {
  it('keeps ids where the element is the same, matched by words and place, and keeps design fields', () => {
    const first = read('<section><h1>Title</h1><p>Body text</p><button>Buy</button></section>');
    const root = first.root as DesignElement;
    // Mark one element as locked and named by a person.
    const button = root.children[2] as DesignElement;
    root.children[2] = { ...button, locked: true, name: 'Buy button' };
    const rewritten = read('<section><h1>Title</h1><p>Body text, edited</p><button>Buy</button></section>', root);
    const kids = rewritten.root.children as DesignElement[];
    expect(rewritten.root.id).toBe(root.id);
    expect(kids[0]!.id).toBe((root.children[0] as DesignElement).id);
    expect(kids[1]!.id).toBe((root.children[1] as DesignElement).id);
    expect(kids[2]!.id).toBe(button.id);
    expect(kids[2]).toMatchObject({ locked: true, name: 'Buy button' });
  });

  it('a new element gets a fresh id, and an element that is gone is not reused by accident', () => {
    const first = read('<div><p>A</p><p>B</p></div>');
    const root = first.root;
    const rewritten = read('<div><p>A</p><span>New</span></div>', root);
    const kids = rewritten.root.children as DesignElement[];
    expect(kids[0]!.id).toBe((root.children[0] as DesignElement).id);
    expect(kids[1]!.id).not.toBe((root.children[1] as DesignElement).id);
  });
});

/** A seeded generator for trees the writer can produce, so every read can be checked against them. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TAGS = ['div', 'section', 'p', 'span', 'h1', 'h2', 'strong', 'em', 'button', 'a', 'ul', 'li', 'img', 'br', 'svg', 'path', 'table', 'td'] as const;
const STYLES = [
  ['color', ['red', '#1f3fe0', 'var(--colour-accent)']],
  ['font-size', ['14px', '2rem']],
  ['padding', ['4px 8px', 'var(--space-3)']],
  ['display', ['flex', 'grid', 'none']],
  ['border-radius', ['8px']],
] as const;
const WORDS = ['Hello', 'Tom & Jerry', '<3', 'a "quoted" word', 'x > y', 'Plain', '©'];

function randomTree(r: () => number, seed: number): DesignElement {
  let counter = 0;
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
  const make = (depth: number): DesignElement => {
    counter++;
    const tag = pick(TAGS);
    const style: Record<string, string> = {};
    for (const [prop, values] of STYLES) if (r() < 0.3) style[prop] = pick(values);
    const el: DesignElement = { id: `s${seed}-${counter}`, tag, style, children: [] };
    if (tag === 'img') el.attrs = { src: `asset:pic${counter}`, alt: 'Pic' };
    if (tag === 'a') el.attrs = { href: `#target${counter}` };
    if (tag === 'br' || tag === 'img') return el;
    const kids = depth > 3 ? 0 : Math.floor(r() * 4);
    let lastWasText = false;
    for (let i = 0; i < kids; i++) {
      if (!lastWasText && r() < 0.4) {
        el.children.push({ text: pick(WORDS) });
        lastWasText = true;
      } else {
        el.children.push(make(depth + 1));
        lastWasText = false;
      }
    }
    // A text node made only of spaces, or next to another text node, would not survive a read: keep the tree readable.
    if (el.children.some((c) => 'tag' in c)) el.children = el.children.filter((c) => 'tag' in c || c.text.trim() !== '');
    return el;
  };
  return make(0);
}

/** Merges text runs the way a read does, so the expected tree is the one a read gives. */
function normalise(el: DesignElement): DesignElement {
  const children: DesignNode[] = [];
  for (const c of el.children) {
    if ('tag' in c) children.push(normalise(c));
    else {
      const last = children[children.length - 1];
      if (last && !('tag' in last)) last.text += c.text;
      else children.push({ text: c.text });
    }
  }
  const out: DesignElement = { ...el, children };
  if (!out.attrs || Object.keys(out.attrs).length === 0) delete out.attrs;
  return out;
}

describe('writeHtml and readHtml agree', () => {
  it('reading what the writer wrote gives the same tree, for 150 random trees', () => {
    for (let seed = 1; seed <= 150; seed++) {
      const tree = randomTree(rng(seed), seed);
      const html = writeHtml(tree);
      const back = readHtml(html, { idPrefix: PREFIX }).root;
      expect(back, `seed ${seed}\n${html}`).toStrictEqual(normalise(tree));
    }
  });

  it('with the previous tree, design fields are kept too', () => {
    const tree = randomTree(rng(999), 999);
    tree.locked = true;
    tree.name = 'Top';
    const html = writeHtml(tree);
    const back = readHtml(html, { idPrefix: PREFIX, previous: tree }).root;
    expect(back.locked).toBe(true);
    expect(back.name).toBe('Top');
    expect(back).toStrictEqual(normalise(tree));
  });

  it('writes every element with its data-cid', () => {
    const tree = randomTree(rng(7), 7);
    const html = writeHtml(tree);
    const count = (html.match(/<[a-z][^>]*>/g) ?? []).filter((t) => !t.startsWith('</')).length;
    const cids = (html.match(/data-cid="/g) ?? []).length;
    expect(cids).toBe(count);
  });

  it('a board of 300 elements reads in well under 20 ms', () => {
    const kids = Array.from({ length: 300 }, (_, i) => `<div class="card" data-cid="k${i}"><h3>Card ${i}</h3><p>Words for ${i}</p></div>`).join('');
    readHtml(`<section>${kids}</section>`, { idPrefix: PREFIX });
    const started = performance.now();
    const result = read(`<section>${kids}</section>`);
    const took = performance.now() - started;
    expect(result.root.children.length).toBe(300);
    console.info(`readHtml: 300 elements took ${took.toFixed(2)} ms`);
    expect(took).toBeLessThan(20);
  });
});

describe('writeHtml: hidden elements', () => {
  const tree = (hidden: boolean): DesignElement => ({
    id: 'root',
    tag: 'div',
    style: { display: 'flex' },
    children: [{ id: 'kid', tag: 'p', style: {}, hidden, children: [{ text: 'Words' }] }],
  });

  it('marks a hidden element with the hidden attribute, so the preview and exports do not show it', () => {
    const html = writeHtml(tree(true));
    expect(html).toMatch(/<p data-cid="kid" hidden>/);
    expect(html).toContain('[hidden]{display:none !important}');
  });

  it('writes no hidden marker when nothing is hidden', () => {
    const html = writeHtml(tree(false));
    expect(html).not.toMatch(/hidden>/);
    expect(html).not.toContain('display:none');
  });
});
