/**
 * The page-side half of "Point at the preview": which selector is chosen, what is collected from one element, what is never
 * collected, and what the extension sends on. The real script files are loaded, not copies of them.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

const DIR = path.join(process.cwd(), 'extensions/browser');
type Point = {
  chooseSelector: (el: Element) => { selector: string; kind: string };
  collect: (el: Element, page: { url: string; title?: string }) => Record<string, any>;
  blanksWithin: (el: Element) => Array<{ x: number; y: number; width: number; height: number }>;
  cleanPick: (raw: unknown) => Record<string, any> | null;
};
let P: Point;

beforeAll(() => {
  vm.runInThisContext(readFileSync(path.join(DIR, 'redact.js'), 'utf8'));
  vm.runInThisContext(readFileSync(path.join(DIR, 'pointCollect.js'), 'utf8'));
  P = (globalThis as unknown as { CodopticPoint: Point }).CodopticPoint;
});

beforeEach(() => {
  document.body.innerHTML = '';
});

const place = (el: Element, box = { x: 10, y: 20, width: 100, height: 30 }) => {
  (el as HTMLElement).getBoundingClientRect = () => ({ ...box, top: box.y, left: box.x, right: box.x + box.width, bottom: box.y + box.height, toJSON() { return box; } }) as DOMRect;
  return el;
};

describe('choosing a stable selector', () => {
  it('uses a unique id first', () => {
    document.body.innerHTML = '<div><button id="save">Save</button></div>';
    const el = document.querySelector('button')!;
    const { selector, kind } = P.chooseSelector(el);
    expect(kind).toBe('id');
    expect(selector).toBe('#save');
    expect(document.querySelectorAll(selector)).toHaveLength(1);
  });

  it('skips a duplicated id and uses data-testid', () => {
    document.body.innerHTML = '<button id="dup" data-testid="pay-now">Pay</button><button id="dup">Other</button>';
    const el = document.querySelector('button')!;
    const { selector, kind } = P.chooseSelector(el);
    expect(kind).toBe('testid');
    expect(selector).toBe('[data-testid="pay-now"]');
    expect(document.querySelectorAll(selector)[0]).toBe(el);
  });

  it('uses aria-label before a path', () => {
    document.body.innerHTML = '<section><button aria-label="Close dialog">X</button><button>Y</button></section>';
    const el = document.querySelector('button')!;
    expect(P.chooseSelector(el)).toEqual({ selector: 'button[aria-label="Close dialog"]', kind: 'label' });
  });

  it('falls back to a path that matches exactly one element', () => {
    document.body.innerHTML = '<main><ul><li>a</li><li><a>one</a><a>two</a></li></ul></main>';
    const el = document.querySelectorAll('a')[1]!;
    const { selector, kind } = P.chooseSelector(el);
    expect(kind).toBe('path');
    expect(selector).toMatch(/nth-of-type/);
    expect(document.querySelectorAll(selector)).toHaveLength(1);
    expect(document.querySelector(selector)).toBe(el);
  });
});

describe('collecting one element', () => {
  it('keeps tag, role, name, words, box and the page address without its query values', () => {
    document.body.innerHTML = '<button id="go" class="big">  Go   to checkout </button>';
    const el = place(document.querySelector('button')!, { x: 5, y: 6, width: 120, height: 40 });
    const got = P.collect(el, { url: 'https://shop.example.com/cart?token=abc#top', title: 'Cart' });
    expect(got).toMatchObject({
      tag: 'button', role: 'button', name: 'Go to checkout', text: 'Go to checkout', selector: '#go', selectorKind: 'id',
      box: { x: 5, y: 6, width: 120, height: 40 }, url: 'https://shop.example.com/cart', title: 'Cart', private: false,
    });
  });

  it('caps the words at 300 characters', () => {
    document.body.innerHTML = `<p id="long">${'word '.repeat(200)}</p>`;
    expect(P.collect(document.getElementById('long')!, { url: 'https://a.example/' }).text.length).toBeLessThanOrEqual(300);
  });

  it('keeps only a few computed styles', () => {
    document.body.innerHTML = '<p id="s" style="color: rgb(1, 2, 3); font-size: 18px">Hi</p>';
    const styles = P.collect(document.getElementById('s')!, { url: 'https://a.example/' }).styles;
    expect(Object.keys(styles).length).toBeGreaterThan(0);
    expect(Object.keys(styles).length).toBeLessThanOrEqual(12);
    expect(styles.color).toBeDefined();
  });

  // React 19 development builds no longer keep _debugSource. They keep the element's creation stack (_debugStack) and its owner
  // (_debugOwner). Only a source-path frame of the dev bundler is trusted for a file, and no line is taken from it.
  it('names the component from the owner chain, and a file only from a source-path frame, always as likely', () => {
    document.body.innerHTML = '<button id="b">Save</button>';
    const el = document.getElementById('b') as HTMLElement & Record<string, unknown>;
    const stack = [
      'Error: react-stack-top-frame',
      '    at exports.jsx (webpack-internal:///(app-pages-browser)/./node_modules/react/cjs/react-jsx-runtime.development.js:1:1)',
      '    at Save (webpack-internal:///(app-pages-browser)/./components/code-space/Save.tsx:12:5)',
    ].join('\n');
    const owner = { elementType: { name: 'SaveButton' }, _debugOwner: { elementType: { name: 'Card' }, _debugOwner: null } };
    el['__reactFiber$test'] = { _debugStack: { stack }, _debugOwner: owner, elementType: 'button' };
    expect(P.collect(el, { url: 'https://a.example/' }).source).toEqual({ component: 'SaveButton', file: 'components/code-space/Save.tsx', likely: true });
  });

  it('gives only the component name, as likely, when the stack only shows the built bundle', () => {
    document.body.innerHTML = '<button id="b">Save</button>';
    const el = document.getElementById('b') as HTMLElement & Record<string, unknown>;
    const stack = 'Error: react-stack-top-frame\n    at exports.jsx (http://localhost:4000/bundle.js:23792:33)\n    at Save (http://localhost:4000/bundle.js:23842:55)';
    el['__reactFiber$test'] = { _debugStack: { stack }, _debugOwner: { elementType: { name: 'Save' }, _debugOwner: null }, elementType: 'button' };
    expect(P.collect(el, { url: 'https://a.example/' }).source).toEqual({ component: 'Save', likely: true });
  });

  it('names the component through a memo or forwardRef wrapper that has a display name', () => {
    document.body.innerHTML = '<button id="b">Save</button>';
    const el = document.getElementById('b') as HTMLElement & Record<string, unknown>;
    el['__reactFiber$test'] = { _debugStack: null, _debugOwner: { elementType: { displayName: 'SaveWrapper' }, _debugOwner: null }, elementType: 'button' };
    expect(P.collect(el, { url: 'https://a.example/' }).source).toEqual({ component: 'SaveWrapper', likely: true });
  });

  it('reads a source place from a data attribute left by an inspector plugin, as likely', () => {
    document.body.innerHTML = '<div id="c" data-source-file="src/Card.tsx" data-source-line="7">Card</div>';
    expect(P.collect(document.getElementById('c')!, { url: 'https://a.example/' }).source).toEqual({ file: 'src/Card.tsx', line: 7, likely: true });
  });
});

describe('what is never collected', () => {
  it('never reads what is typed in a password field, and gives no name or words for it', () => {
    document.body.innerHTML = '<form><label for="pw">Password</label><input id="pw" type="password" name="pw" value="hunter2-secret"></form>';
    const got = P.collect(document.getElementById('pw')!, { url: 'https://a.example/login' });
    expect(got.private).toBe(true);
    expect(got.name).toBe('');
    expect(got.text).toBe('');
    expect(JSON.stringify(got)).not.toContain('hunter2');
  });

  it('treats a card number field as private by its name', () => {
    document.body.innerHTML = '<input id="card" name="card_number" value="4111111111111111">';
    const got = P.collect(document.getElementById('card')!, { url: 'https://a.example/pay' });
    expect(got.private).toBe(true);
    expect(JSON.stringify(got)).not.toContain('4111');
  });

  it('blanks the private fields inside a picked region', () => {
    document.body.innerHTML = '<div id="box"><input type="password" value="x"><span>Shown</span></div>';
    const box = place(document.getElementById('box')!, { x: 0, y: 0, width: 300, height: 80 });
    const pw = place(document.querySelector('input')!, { x: 10, y: 10, width: 120, height: 20 });
    expect(pw).toBeTruthy();
    expect(P.blanksWithin(box)).toEqual([{ x: 10, y: 10, width: 120, height: 20 }]);
  });
});

describe('cleaning what the page sent', () => {
  it('keeps the known keys, drops anything else, and clamps the note', () => {
    const got = P.cleanPick({
      kind: 'pick', note: 'n'.repeat(500), tag: 'button', role: 'button', name: 'Save', text: 'Save', selector: '#save', selectorKind: 'id',
      box: { x: 1, y: 2, width: 3, height: 4 }, styles: { color: 'red', evil: { nested: true } }, url: 'https://a.example/x', value: 'typed secret',
      vw: 1000, vh: 700, dpr: 2, blanks: [{ x: 1, y: 1, width: 1, height: 1 }, 'junk'],
    });
    expect(got).not.toBeNull();
    expect(got!.note.length).toBe(300);
    expect(got).not.toHaveProperty('value');
    expect(got!.styles).toEqual({ color: 'red' });
    expect(got!.blanks).toEqual([{ x: 1, y: 1, width: 1, height: 1 }]);
  });

  it('refuses a box that is not numbers and an unknown kind', () => {
    expect(P.cleanPick({ kind: 'pick', box: { x: 'a', y: 0, width: 1, height: 1 }, url: 'https://a.example/' })).toBeNull();
    expect(P.cleanPick({ kind: 'other' })).toBeNull();
  });
});
