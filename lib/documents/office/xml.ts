/**
 * A small XML tree for Office parts. Text and attribute values are kept in their escaped form, so a part that was
 * read and written back without edits comes out with the same characters. DOCTYPE and entity declarations are refused,
 * so no external entity is ever resolved; only the five predefined entities and numeric references are accepted.
 */

import { checkTimeBudget } from './budget';

export interface XmlElement {
  name: string;
  attrs: [string, string][];
  children: XmlNode[];
  selfClosing: boolean;
}
/** Escaped text, or a comment, processing instruction or CDATA block kept as written. */
export type XmlNode = XmlElement | { raw: string };

export class XmlError extends Error {}

const PREDEFINED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

export function decodeXml(escaped: string): string {
  return escaped.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (whole, body: string) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    }
    return PREDEFINED[body] ?? whole;
  });
}

export function escapeXml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** The most nested elements one part may have. Deeper nesting is refused, so no walk over the tree can overflow the stack. */
export const MAX_XML_DEPTH = 200;
/** The most characters one part may hold. A larger part is refused before it is parsed. */
export const MAX_XML_PART_CHARS = 32 * 1024 * 1024;

const TAG = /<(\/?)([A-Za-z_][\w.:-]*)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/y;

/**
 * Parses one part in one forward pass. Each comment, processing instruction and CDATA block is closed with indexOf, and a
 * missing end refuses the part at once, so a hostile part cannot make the scan quadratic. Depth and size are capped.
 */
export function parseXml(text: string): XmlElement {
  if (text.length > MAX_XML_PART_CHARS) throw new XmlError('the part is too large to read');
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw new XmlError('the part declares a DOCTYPE or entities, which are not accepted');
  const root: XmlElement = { name: '#root', attrs: [], children: [], selfClosing: false };
  const stack: XmlElement[] = [root];
  const top = () => stack[stack.length - 1]!;
  const pushText = (raw: string) => {
    if (!raw) return;
    if (raw.includes('&')) {
      const amp = raw.replace(/&(?!(?:#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);)/g, '');
      if (amp !== raw) throw new XmlError('the part has an unknown entity');
    }
    if (raw.includes('<')) throw new XmlError('the part has a stray <');
    const kids = top().children;
    const prev = kids[kids.length - 1];
    if (prev && !('name' in prev)) prev.raw += raw;
    else kids.push({ raw });
  };
  let at = 0;
  let steps = 0;
  while (at < text.length) {
    if (++steps % 4096 === 0) checkTimeBudget();
    const open = text.indexOf('<', at);
    if (open < 0) {
      pushText(text.slice(at));
      break;
    }
    pushText(text.slice(at, open));
    if (text.startsWith('<!--', open)) {
      const close = text.indexOf('-->', open + 4);
      if (close < 0) throw new XmlError('the part has a comment that never ends');
      top().children.push({ raw: text.slice(open, close + 3) });
      at = close + 3;
      continue;
    }
    if (text.startsWith('<?', open)) {
      const close = text.indexOf('?>', open + 2);
      if (close < 0) throw new XmlError('the part has a processing instruction that never ends');
      top().children.push({ raw: text.slice(open, close + 2) });
      at = close + 2;
      continue;
    }
    if (text.startsWith('<![CDATA[', open)) {
      const close = text.indexOf(']]>', open + 9);
      if (close < 0) throw new XmlError('the part has a CDATA block that never ends');
      top().children.push({ raw: text.slice(open, close + 3) });
      at = close + 3;
      continue;
    }
    TAG.lastIndex = open;
    const match = TAG.exec(text);
    if (!match) throw new XmlError('the part has a stray <');
    at = TAG.lastIndex;
    const [, closing, name, attrText, selfClose] = match;
    if (closing) {
      const closed = stack.pop();
      if (!closed || closed.name !== name || stack.length === 0) throw new XmlError(`the part closes </${name}> out of order`);
      continue;
    }
    const attrs: [string, string][] = [];
    for (const a of (attrText ?? '').matchAll(/([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs.push([a[1]!, a[2] ?? a[3] ?? '']);
    const element: XmlElement = { name: name!, attrs, children: [], selfClosing: selfClose === '/' };
    top().children.push(element);
    if (!element.selfClosing) {
      if (stack.length > MAX_XML_DEPTH) throw new XmlError('the part is nested too deep');
      stack.push(element);
    }
  }
  if (stack.length !== 1) throw new XmlError(`the part ends inside <${top().name}>`);
  if (!root.children.some((c) => 'name' in c)) throw new XmlError('the part has no element');
  return root;
}

/** The first element child, which is the document element for a parsed part. */
export function documentElement(root: XmlElement): XmlElement {
  const el = root.children.find((c): c is XmlElement => 'name' in c);
  if (!el) throw new XmlError('the part has no element');
  return el;
}

export function serializeXml(node: XmlNode): string {
  if (!('name' in node)) return node.raw;
  if (node.name === '#root') return node.children.map(serializeXml).join('');
  const attrs = node.attrs.map(([k, v]) => ` ${k}="${v}"`).join('');
  if (node.selfClosing && node.children.length === 0) return `<${node.name}${attrs}/>`;
  return `<${node.name}${attrs}>${node.children.map(serializeXml).join('')}</${node.name}>`;
}

/** Every descendant element with this name, in document order. */
export function findAll(el: XmlElement, name: string, out: XmlElement[] = []): XmlElement[] {
  for (const kid of el.children) {
    if (!('name' in kid)) continue;
    if (kid.name === name) out.push(kid);
    findAll(kid, name, out);
  }
  return out;
}

export function attr(el: XmlElement, name: string): string | undefined {
  const found = el.attrs.find(([k]) => k === name);
  return found ? decodeXml(found[1]) : undefined;
}

export function setAttr(el: XmlElement, name: string, value: string): void {
  const found = el.attrs.find(([k]) => k === name);
  if (found) found[1] = escapeXml(value);
  else el.attrs.push([name, escapeXml(value)]);
}

export function childElements(el: XmlElement, name?: string): XmlElement[] {
  return el.children.filter((c): c is XmlElement => 'name' in c && (name === undefined || c.name === name));
}

/** The decoded text of an element's own text nodes and CDATA, with nothing added between them. */
export function textContent(el: XmlElement): string {
  let out = '';
  for (const kid of el.children) {
    if ('name' in kid) out += textContent(kid);
    else if (kid.raw.startsWith('<![CDATA[')) out += kid.raw.slice(9, -3);
    else if (!kid.raw.startsWith('<')) out += decodeXml(kid.raw);
  }
  return out;
}

