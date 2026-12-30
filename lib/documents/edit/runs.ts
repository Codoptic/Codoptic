/**
 * Text inside one paragraph, as a list of text pieces ("units"). A sentence Word has split over several runs is one
 * string here, so a search finds it and a replacement keeps the formatting of the first piece it touches.
 */
import { childElements, escapeXml, setAttr, type XmlElement } from '../office/xml';
import { EditError } from './session';

export interface Names {
  /** The run element: w:r for Word, a:r for slides. */
  run: string;
  /** The text element inside a run: w:t or a:t. */
  text: string;
  /** Word only: deleted text sits in this element and is not part of the live text. */
  skipInside?: string;
  /** Word only: the element that holds deleted text inside a tracked deletion. */
  deletedText?: string;
}

export interface Unit {
  el: XmlElement;
  run: XmlElement;
  parent: XmlElement;
  s: string;
}

const PROPS = new Set(['w:pPr', 'a:pPr', 'w:rPr', 'a:rPr']);

/** Walks a paragraph in order and returns its live text pieces. Text inside a deletion is left out. `parent` is the element that holds the run. */
export function units(p: XmlElement, names: Names): Unit[] {
  const out: Unit[] = [];
  const walk = (el: XmlElement, run: XmlElement | undefined, container: XmlElement) => {
    for (const kid of childElements(el)) {
      if (kid.name === names.skipInside || PROPS.has(kid.name)) continue;
      if (kid.name === names.run) walk(kid, kid, el);
      else if (kid.name === names.text && run) out.push({ el: kid, run, parent: container, s: textOfUnit(kid) });
      else walk(kid, run, el);
    }
  };
  walk(p, undefined, p);
  return out;
}

export function textOfUnit(el: XmlElement): string {
  let out = '';
  for (const kid of el.children) {
    if ('name' in kid) continue;
    if (kid.raw.startsWith('<')) continue;
    out += decodeText(kid.raw);
  }
  return out;
}

function decodeText(raw: string): string {
  return raw.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (whole, body: string) => {
    if (body[0] === '#') return String.fromCodePoint(body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10));
    return ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" } as Record<string, string>)[body] ?? whole;
  });
}

/** Writes a piece's text into its element, keeping leading and trailing spaces. */
export function setUnitText(el: XmlElement, text: string): void {
  el.children = text ? [{ raw: escapeXml(text) }] : [];
  if (text !== text.trim()) setAttr(el, 'xml:space', 'preserve');
}

export function paragraphText(p: XmlElement, names: Names): string {
  return units(p, names).map((u) => u.s).join('');
}

export function newRun(names: Names, text: string, rPr?: XmlElement, deleted = false): XmlElement {
  const run: XmlElement = { name: names.run, attrs: [], children: [], selfClosing: false };
  if (rPr) run.children.push(structuredClone(rPr));
  const t: XmlElement = { name: deleted && names.deletedText ? names.deletedText : names.text, attrs: [], children: [], selfClosing: false };
  setUnitText(t, text);
  run.children.push(t);
  return run;
}

/** Appends a run with the text to a paragraph that has no text pieces yet. */
function appendRun(p: XmlElement, names: Names, text: string): void {
  p.children.push(newRun(names, text));
}

/** Replaces live text from `start` to `end` (offsets in the live text). The first piece touched keeps its formatting. */
export function replaceUntracked(p: XmlElement, names: Names, start: number, end: number, replacement: string): void {
  const list = units(p, names);
  if (!list.length) {
    if (replacement) appendRun(p, names, replacement);
    return;
  }
  let offset = 0;
  let placed = false;
  for (const u of list) {
    const a = offset;
    const b = offset + u.s.length;
    offset = b;
    const lo = Math.min(Math.max(start - a, 0), u.s.length);
    const hi = Math.min(Math.max(end - a, 0), u.s.length);
    if (hi <= lo) continue;
    const piece = placed ? '' : replacement;
    placed = true;
    setUnitText(u.el, `${u.s.slice(0, lo)}${piece}${u.s.slice(hi)}`);
  }
  if (!placed && replacement) setUnitText(list[0]!.el, replacement + list[0]!.s);
}

let revision = 9000;
export function nextRevisionId(): number {
  revision += 1;
  return revision;
}

/**
 * A tracked replacement for Word: the old text goes in w:del (with w:delText), the new text in w:ins. A run that holds
 * more than one text element, or sits inside an insertion or deletion, cannot be split this way and is refused.
 */
export function replaceTracked(p: XmlElement, names: Names, start: number, end: number, replacement: string, author: string, date: string): void {
  const list = units(p, names);
  const rPrName = names.run.replace(/r$/, 'rPr');
  if (!list.length) {
    if (replacement) p.children.push(wrap('w:ins', newRun(names, replacement), author, date));
    return;
  }
  // The insertion goes after the last deletion, so the old words read as one deleted phrase, and it takes the formatting of the first piece.
  const overlapping = list.filter((u, i) => {
    const a = list.slice(0, i).reduce((n, x) => n + x.s.length, 0);
    return Math.min(end, a + u.s.length) > Math.max(start, a);
  });
  const lastHit = overlapping[overlapping.length - 1];
  const firstRPr = overlapping[0] ? childElements(overlapping[0].run).find((c) => c.name === rPrName) : undefined;
  let offset = 0;
  for (const u of list) {
    const a = offset;
    const b = offset + u.s.length;
    offset = b;
    const lo = Math.min(Math.max(start - a, 0), u.s.length);
    const hi = Math.min(Math.max(end - a, 0), u.s.length);
    if (hi <= lo) continue;
    const kids = childElements(u.run);
    const texts = kids.filter((c) => c.name === names.text).length;
    const other = kids.filter((c) => c.name !== rPrName && c.name !== names.text);
    if (texts !== 1 || other.length || u.parent.name === 'w:ins' || u.parent.name === 'w:del') {
      throw new EditError('this part of the paragraph cannot be shown as a tracked change; change it without tracking');
    }
    const rPr = kids.find((c) => c.name === rPrName);
    const nodes: XmlElement[] = [];
    if (lo > 0) nodes.push(newRun(names, u.s.slice(0, lo), rPr));
    nodes.push(wrap('w:del', newRun(names, u.s.slice(lo, hi), rPr, true), author, date));
    if (u === lastHit && replacement) nodes.push(wrap('w:ins', newRun(names, replacement, firstRPr), author, date));
    if (hi < u.s.length) nodes.push(newRun(names, u.s.slice(hi), rPr));
    const index = u.parent.children.indexOf(u.run);
    if (index < 0) throw new EditError('the paragraph changed while it was being edited');
    u.parent.children.splice(index, 1, ...nodes);
  }
}

function wrap(kind: 'w:del' | 'w:ins', run: XmlElement, author: string, date: string): XmlElement {
  return { name: kind, attrs: [['w:id', String(nextRevisionId())], ['w:author', escapeXml(author)], ['w:date', date]], children: [run], selfClosing: false };
}
