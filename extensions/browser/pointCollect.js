/**
 * What "Point at the preview" keeps about one picked element: a stable selector, its name and visible words, its box, a few
 * computed styles, the page address without query values, and where the page says the element comes from. Typed values are
 * never read. Loaded into the page after redact.js; the extension's background script checks the result again (cleanPick).
 */
(function (root, factory) {
  // The require is for the node tests only; the page has redact.js loaded before this file.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const point = factory(root.CodopticRedact || (typeof require === 'function' ? require('./redact.js') : null));
  if (typeof module === 'object' && module.exports) module.exports = point;
  else root.CodopticPoint = point;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (rules) {
  const WORDS_MAX = 300;
  const NAME_MAX = 120;
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE']);
  const STYLES = ['display', 'position', 'color', 'background-color', 'font-family', 'font-size', 'font-weight', 'padding', 'margin', 'border-radius', 'opacity', 'visibility'];
  const IMPLICIT = { a: 'link', button: 'button', textarea: 'textbox', select: 'combobox', img: 'img', nav: 'navigation', main: 'main', header: 'banner', footer: 'contentinfo', ul: 'list', ol: 'list', li: 'listitem', h1: 'heading', h2: 'heading', h3: 'heading', h4: 'heading', h5: 'heading', h6: 'heading', dialog: 'dialog' };
  const INPUT_ROLE = { button: 'button', submit: 'button', reset: 'button', checkbox: 'checkbox', radio: 'radio', range: 'slider', search: 'searchbox', email: 'textbox', text: 'textbox', url: 'textbox', tel: 'textbox', number: 'spinbutton' };

  const clip = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
  const esc = (value) => String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const tagOf = (el) => el.tagName.toLowerCase();

  /** A field whose typed value must never leave the page: a password, a file, a payment or one-time code, or a hidden input. */
  function privateField(el) {
    if (!rules) return false;
    const field = {
      type: el.getAttribute('type'), hidden: el.type === 'hidden', name: el.getAttribute('name'), id: el.id,
      autocomplete: el.getAttribute('autocomplete'), placeholder: el.getAttribute('placeholder'),
      label: el.labels && el.labels[0] ? el.labels[0].textContent : el.getAttribute('aria-label'),
    };
    return rules.fieldPrivacy(field) !== null;
  }

  function roleOf(el) {
    const explicit = el.getAttribute('role');
    if (explicit) return explicit.split(' ')[0];
    if (tagOf(el) === 'input') return INPUT_ROLE[(el.getAttribute('type') || 'text').toLowerCase()] || 'textbox';
    return IMPLICIT[tagOf(el)] || '';
  }

  /** The visible words of an element, without what is in scripts, styles or private fields. */
  function wordsOf(el) {
    const out = [];
    const walk = (node) => {
      if (out.join(' ').length >= WORDS_MAX) return;
      if (node.nodeType === 3) return void out.push(node.textContent);
      if (node.nodeType !== 1 || SKIP.has(node.tagName) || privateField(node)) return;
      for (const child of node.childNodes) walk(child);
    };
    walk(el);
    return clip(out.join(' '), WORDS_MAX);
  }

  /** The name a screen reader would give: aria-label, then a label, then alt text, then the words (short ones only). */
  function nameOf(el, doc) {
    if (privateField(el)) return '';
    const labelled = el.getAttribute('aria-labelledby');
    if (labelled) {
      const text = labelled.split(/\s+/).map((id) => doc.getElementById(id)?.textContent ?? '').join(' ');
      if (clip(text, NAME_MAX)) return clip(text, NAME_MAX);
    }
    const aria = el.getAttribute('aria-label');
    if (aria) return clip(aria, NAME_MAX);
    if (el.labels && el.labels[0]) return clip(el.labels[0].textContent, NAME_MAX);
    if (el.getAttribute('alt')) return clip(el.getAttribute('alt'), NAME_MAX);
    if (el.getAttribute('title')) return clip(el.getAttribute('title'), NAME_MAX);
    const words = wordsOf(el);
    return words.length <= NAME_MAX ? words : '';
  }

  /** A selector that matches this element and no other: id, data-testid, aria-label, then the path from the nearest unique ancestor. */
  function chooseSelector(el) {
    const doc = el.ownerDocument;
    const unique = (selector) => {
      try { return doc.querySelectorAll(selector).length === 1 && doc.querySelector(selector) === el; } catch { return false; }
    };
    if (el.id) {
      const sel = `#${el.id.replace(/[^A-Za-z0-9_-]/g, (c) => `\\${c}`)}`;
      if (!/^#\d/.test(sel) && unique(sel)) return { selector: sel, kind: 'id' };
    }
    const testid = el.getAttribute('data-testid');
    if (testid && unique(`[data-testid="${esc(testid)}"]`)) return { selector: `[data-testid="${esc(testid)}"]`, kind: 'testid' };
    const label = el.getAttribute('aria-label');
    if (label && unique(`${tagOf(el)}[aria-label="${esc(label)}"]`)) return { selector: `${tagOf(el)}[aria-label="${esc(label)}"]`, kind: 'label' };
    const parts = [];
    let node = el;
    while (node && node.nodeType === 1 && tagOf(node) !== 'html') {
      const parent = node.parentElement;
      const index = parent ? [...parent.children].filter((c) => c.tagName === node.tagName).indexOf(node) + 1 : 1;
      parts.unshift(`${tagOf(node)}:nth-of-type(${index})`);
      const path = parts.join(' > ');
      if (unique(path)) return { selector: path.slice(0, 300), kind: 'path' };
      if (node.id && unique(`#${node.id.replace(/[^A-Za-z0-9_-]/g, (c) => `\\${c}`)} ${path}`)) return { selector: `#${node.id.replace(/[^A-Za-z0-9_-]/g, (c) => `\\${c}`)} ${path}`.slice(0, 300), kind: 'path' };
      node = parent;
    }
    return { selector: parts.join(' > ').slice(0, 300), kind: 'path' };
  }

  /** The component that rendered an element: the first owner in React's owner chain with a name. */
  function ownerName(fiber) {
    let owner = fiber._debugOwner;
    for (let i = 0; owner && i < 30; i += 1, owner = owner._debugOwner) {
      const type = owner.elementType || owner.type;
      const isType = (type && typeof type === 'object') || typeof type === 'function';
      const name = isType ? type.displayName || type.name : '';
      if (typeof name === 'string' && name) return clip(name, 80);
    }
    return '';
  }

  /** A file from the creation stack, only when it is a source path of the dev bundler (webpack-internal:///…/./path). Never a bundle. */
  const SOURCE_FRAME = /webpack-internal:\/\/\/(?:\([^)]*\)\/)*\.\/((?!node_modules\/)[^\s?#()]+\.[cm]?[jt]sx?)/;
  function fileFromStack(stack) {
    for (const line of String(stack || '').split('\n')) {
      const match = SOURCE_FRAME.exec(line);
      if (match) return match[1];
    }
    return '';
  }

  /**
   * Where the page itself says this element comes from. React 19 development builds keep no _debugSource: the component comes from
   * the owner chain and a file from the creation stack, and both are always "likely", because no source map is read here.
   * Otherwise an inspector plugin's data attributes.
   */
  function sourceOf(el) {
    const key = Object.keys(el).find((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
    if (key) {
      let fiber = el[key];
      for (let i = 0; fiber && i < 30; i += 1, fiber = fiber.return) {
        const component = ownerName(fiber);
        const file = fileFromStack(fiber._debugStack && fiber._debugStack.stack);
        if (component || file) return { ...(component ? { component } : {}), ...(file ? { file: clip(file, 200) } : {}), likely: true };
      }
    }
    const file = el.getAttribute('data-source-file') || el.getAttribute('data-inspector-file') || el.getAttribute('data-loc-file');
    const line = Number(el.getAttribute('data-source-line') || el.getAttribute('data-inspector-line') || el.getAttribute('data-loc-line'));
    if (file) return { file: clip(file, 200), ...(Number.isFinite(line) && line > 0 ? { line } : {}), likely: true };
    const component = el.getAttribute('data-component') || el.getAttribute('data-component-name');
    return component ? { component: clip(component, 80), likely: true } : null;
  }

  function stylesOf(el, win) {
    const computed = win.getComputedStyle(el);
    const out = {};
    for (const name of STYLES) {
      const value = computed.getPropertyValue(name);
      if (value) out[name] = clip(value, 120);
    }
    return out;
  }

  /** The boxes of private fields inside an element, in page pixels. The picture covers them so they cannot be read from it. */
  function blanksWithin(el) {
    const found = [];
    const all = [el, ...el.querySelectorAll('*')];
    for (const node of all) {
      if (node.nodeType !== 1 || !privateField(node)) continue;
      const r = node.getBoundingClientRect();
      found.push({ x: r.x, y: r.y, width: r.width, height: r.height });
    }
    return found;
  }

  /** Everything kept about one element. `page` gives the address and title of the page it is on. */
  function collect(el, page) {
    const doc = el.ownerDocument;
    const win = doc.defaultView || globalThis;
    const r = el.getBoundingClientRect();
    const sel = chooseSelector(el);
    const address = rules ? rules.pageAddress(page.url) : null;
    const isPrivate = privateField(el);
    return {
      tag: tagOf(el),
      role: roleOf(el),
      name: nameOf(el, doc),
      text: isPrivate ? '' : wordsOf(el),
      selector: sel.selector,
      selectorKind: sel.kind,
      box: { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) },
      styles: stylesOf(el, win),
      url: address || '',
      title: clip(page.title ?? doc.title ?? '', 200),
      source: sourceOf(el),
      private: isPrivate,
    };
  }

  /** The pick as the page sends it, checked again here: known keys only, numbers and short strings, no typed values. */
  function cleanPick(raw) {
    if (!raw || typeof raw !== 'object' || raw.kind !== 'pick') return null;
    const box = raw.box || {};
    const nums = [box.x, box.y, box.width, box.height];
    if (!nums.every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
    if (!rules || !rules.pageAddress(raw.url)) return null;
    const styles = {};
    if (raw.styles && typeof raw.styles === 'object') {
      for (const [key, value] of Object.entries(raw.styles).slice(0, 12)) {
        if (STYLES.includes(key) && typeof value === 'string') styles[key] = clip(value, 120);
      }
    }
    const blanks = (Array.isArray(raw.blanks) ? raw.blanks : []).slice(0, 20).filter((b) => b && [b.x, b.y, b.width, b.height].every((n) => typeof n === 'number' && Number.isFinite(n))).map((b) => ({ x: b.x, y: b.y, width: b.width, height: b.height }));
    const pick = {
      kind: 'pick',
      note: clip(raw.note, 300),
      tag: clip(raw.tag, 40),
      role: clip(raw.role, 40),
      name: clip(raw.name, NAME_MAX),
      text: clip(raw.text, WORDS_MAX),
      selector: clip(raw.selector, 300),
      selectorKind: ['id', 'testid', 'label', 'path'].includes(raw.selectorKind) ? raw.selectorKind : 'path',
      box: { x: box.x, y: box.y, width: box.width, height: box.height },
      styles,
      url: rules.pageAddress(raw.url),
      title: clip(raw.title, 200),
      source: raw.source && typeof raw.source === 'object' ? { ...(raw.source.component ? { component: clip(raw.source.component, 80) } : {}), ...(raw.source.file ? { file: clip(raw.source.file, 200) } : {}), ...(Number.isFinite(raw.source.line) ? { line: raw.source.line } : {}), likely: raw.source.likely !== false } : null,
      vw: Number(raw.vw) || 0,
      vh: Number(raw.vh) || 0,
      dpr: Number(raw.dpr) > 0 ? Number(raw.dpr) : 1,
      blanks,
    };
    return pick;
  }

  return { chooseSelector, collect, blanksWithin, cleanPick, privateField, nameOf, wordsOf, sourceOf, roleOf };
});
