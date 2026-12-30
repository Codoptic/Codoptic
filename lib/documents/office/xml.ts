/**
 * A small XML tree for Office parts. Text and attribute values are kept in their escaped form, so a part that was
 * read and written back without edits comes out with the same characters. DOCTYPE and entity declarations are refused,
 * so no external entity is ever resolved; only the five predefined entities and numeric references are accepted.
 */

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

/** Parses one part. Throws XmlError on anything that is not plain, well-formed XML. */
export function parseXml(text: string): XmlElement {
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw new XmlError('the part declares a DOCTYPE or entities, which are not accepted');
  const root: XmlElement = { name: '#root', attrs: [], children: [], selfClosing: false };
  const stack: XmlElement[] = [root];
  const tag = /<(\/?)([A-Za-z_][\w.:-]*)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>/g;
  let last = 0;
  let match: RegExpExecArray | null;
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
  while ((match = tag.exec(text))) {
    pushText(text.slice(last, match.index));
    last = tag.lastIndex;
    const whole = match[0];
    if (whole.startsWith('<!--') || whole.startsWith('<?') || whole.startsWith('<![CDATA[')) {
      top().children.push({ raw: whole });
      continue;
    }
    const [, closing, name, attrText, selfClose] = match;
    if (closing) {
      const open = stack.pop();
      if (!open || open.name !== name || stack.length === 0) throw new XmlError(`the part closes </${name}> out of order`);
      continue;
    }
    const attrs: [string, string][] = [];
    for (const a of (attrText ?? '').matchAll(/([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs.push([a[1]!, a[2] ?? a[3] ?? '']);
    const element: XmlElement = { name: name!, attrs, children: [], selfClosing: selfClose === '/' };
    top().children.push(element);
    if (!element.selfClosing) stack.push(element);
  }
  pushText(text.slice(last));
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

