import { addFact, ReverseRefusal, type Scan } from '../scan';

type Plist = string | number | boolean | null | { data: number } | { date: string } | Plist[] | { [key: string]: Plist };

const MAX_DEPTH = 64;
const SECRET_NAME = /(api[_-]?key|token|secret|password|passwd|authorization|cookie|private[_-]?key|credential)/i;

/** A property list, XML or binary. Data values are recorded by length only, never their bytes. */
export function readPlist(scan: Scan, file: string, buf: Buffer): void {
  const value = buf.subarray(0, 8).toString('latin1') === 'bplist00' ? parseBinary(buf) : parseXml(buf.toString('utf8'));
  flatten(scan, file, value, '', 0);
}

function flatten(scan: Scan, file: string, value: Plist, path: string, depth: number): void {
  if (depth > MAX_DEPTH) throw new ReverseRefusal(`the property list nests deeper than ${MAX_DEPTH}`);
  if (Array.isArray(value)) {
    value.forEach((item, i) => flatten(scan, file, item, path ? `${path}.${i}` : String(i), depth + 1));
    return;
  }
  if (value && typeof value === 'object' && !('data' in value) && !('date' in value)) {
    for (const [key, child] of Object.entries(value)) flatten(scan, file, child, path ? `${path}.${key}` : key, depth + 1);
    return;
  }
  const leaf = describe(value);
  const name = path.split('.').pop() ?? '';
  const shown = typeof value === 'string' && SECRET_NAME.test(name) ? '[value not shown]' : leaf;
  addFact(scan, { kind: 'plist_key', where: `${file}#${path}`, text: `${path} = ${shown}`, key: path, value: shown, how: 'plist: key path walk' });
}

function describe(value: Plist): string {
  if (value && typeof value === 'object' && 'data' in value) return `data (${value.data} bytes)`;
  if (value && typeof value === 'object' && 'date' in value) return `date ${value.date}`;
  return String(value);
}

function decodeEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&amp;/g, '&');
}

interface XmlNode {
  tag: string;
  text: string;
  kids: XmlNode[];
}

function parseXml(src: string): Plist {
  const root: XmlNode = { tag: '#root', text: '', kids: [] };
  const stack: XmlNode[] = [root];
  const token = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<(\/?)([A-Za-z][\w-]*)\b[^>]*?(\/?)>|([^<]+)/g;
  let m: RegExpExecArray | null;
  while ((m = token.exec(src)) !== null) {
    const top = stack[stack.length - 1] ?? root;
    if (m[2]) {
      if (m[1] === '/') {
        if (stack.length > 1 && top.tag === m[2]) stack.pop();
      } else {
        if (stack.length > MAX_DEPTH) throw new ReverseRefusal(`the property list nests deeper than ${MAX_DEPTH}`);
        const node: XmlNode = { tag: m[2], text: '', kids: [] };
        top.kids.push(node);
        if (m[3] !== '/') stack.push(node);
      }
    } else if (m[4] !== undefined) {
      top.text += m[4];
    }
  }
  const plist = root.kids.find((node) => node.tag === 'plist') ?? root.kids[0];
  const body = plist?.kids[0] ?? plist;
  if (!body) throw new ReverseRefusal('no property list in this XML');
  return convertXml(body);
}

function convertXml(node: XmlNode): Plist {
  switch (node.tag) {
    case 'dict': {
      const out: { [key: string]: Plist } = {};
      for (let i = 0; i + 1 < node.kids.length; i += 2) {
        const key = node.kids[i];
        const value = node.kids[i + 1];
        if (key && value) out[decodeEntities(key.text.trim())] = convertXml(value);
      }
      return out;
    }
    case 'array':
      return node.kids.map(convertXml);
    case 'string':
      return decodeEntities(node.text);
    case 'integer':
    case 'real':
      return Number(node.text.trim());
    case 'true':
      return true;
    case 'false':
      return false;
    case 'date':
      return { date: node.text.trim() };
    case 'data':
      return { data: node.text.replace(/\s+/g, '').length * 3 / 4 };
    default:
      return null;
  }
}

function readUInt(buf: Buffer, at: number, size: number): number {
  let value = 0;
  for (let i = 0; i < size; i += 1) value = value * 256 + (buf[at + i] ?? 0);
  return value;
}

/** Binary property list (bplist00): trailer, offset table, then typed objects. Bounds are checked on every read. */
function parseBinary(buf: Buffer): Plist {
  if (buf.length < 40) throw new ReverseRefusal('the binary property list is too short');
  const trailer = buf.length - 32;
  const offsetSize = buf[trailer + 6] ?? 0;
  const refSize = buf[trailer + 7] ?? 0;
  const numObjects = Number(buf.readBigUInt64BE(trailer + 8));
  const top = Number(buf.readBigUInt64BE(trailer + 16));
  const tableOffset = Number(buf.readBigUInt64BE(trailer + 24));
  if (offsetSize < 1 || offsetSize > 8 || refSize < 1 || refSize > 8 || numObjects > 100_000 || tableOffset + numObjects * offsetSize > trailer) {
    throw new ReverseRefusal('the binary property list is malformed');
  }
  const need = (at: number, length: number): void => {
    if (at < 0 || at + length > trailer) throw new ReverseRefusal('the binary property list points outside itself');
  };
  const objectAt = (i: number): number => {
    if (i >= numObjects) throw new ReverseRefusal('the binary property list refers to a missing object');
    return readUInt(buf, tableOffset + i * offsetSize, offsetSize);
  };
  const countAndStart = (at: number, info: number): { count: number; start: number } => {
    if (info !== 0x0f) return { count: info, start: at + 1 };
    need(at + 1, 1);
    const size = 1 << ((buf[at + 1] ?? 0) & 0x0f);
    need(at + 2, size);
    return { count: readUInt(buf, at + 2, size), start: at + 2 + size };
  };
  const parse = (i: number, depth: number): Plist => {
    if (depth > MAX_DEPTH) throw new ReverseRefusal(`the property list nests deeper than ${MAX_DEPTH}`);
    const at = objectAt(i);
    need(at, 1);
    const marker = buf[at] ?? 0;
    const type = marker & 0xf0;
    const info = marker & 0x0f;
    if (type === 0x00) return info === 0x08 ? false : info === 0x09 ? true : null;
    if (type === 0x10) {
      const size = 1 << info;
      need(at + 1, size);
      return size <= 6 ? readUInt(buf, at + 1, size) : `integer (${size} bytes)`;
    }
    if (type === 0x20) {
      const size = 1 << info;
      need(at + 1, size);
      return size === 4 ? buf.readFloatBE(at + 1) : size === 8 ? buf.readDoubleBE(at + 1) : null;
    }
    if (type === 0x30) {
      need(at + 1, 8);
      const date = new Date((buf.readDoubleBE(at + 1) + 978307200) * 1000);
      return { date: Number.isNaN(date.getTime()) ? 'invalid date' : date.toISOString() };
    }
    if (type === 0x40) return { data: countAndStart(at, info).count };
    if (type === 0x50) {
      const { count, start } = countAndStart(at, info);
      need(start, count);
      return buf.toString('latin1', start, start + count);
    }
    if (type === 0x60) {
      const { count, start } = countAndStart(at, info);
      need(start, count * 2);
      return Buffer.from(buf.subarray(start, start + count * 2)).swap16().toString('utf16le');
    }
    if (type === 0xa0) {
      const { count, start } = countAndStart(at, info);
      need(start, count * refSize);
      if (count > 5_000) throw new ReverseRefusal('an array in the property list has more than 5000 items');
      return Array.from({ length: count }, (_, k) => parse(readUInt(buf, start + k * refSize, refSize), depth + 1));
    }
    if (type === 0xd0) {
      const { count, start } = countAndStart(at, info);
      need(start, count * 2 * refSize);
      if (count > 5_000) throw new ReverseRefusal('a dictionary in the property list has more than 5000 keys');
      const out: { [key: string]: Plist } = {};
      for (let k = 0; k < count; k += 1) {
        const key = parse(readUInt(buf, start + k * refSize, refSize), depth + 1);
        out[String(key)] = parse(readUInt(buf, start + (count + k) * refSize, refSize), depth + 1);
      }
      return out;
    }
    return null;
  };
  return parse(top, 0);
}
