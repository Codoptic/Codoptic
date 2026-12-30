/**
 * Opens an Office package: size check, kind check, and lazy XML parsing of its parts. Nothing is written to disk
 * and no part is fetched from a link. Used by the reader and by the editor.
 */
import { readZip, type ZipRefusal } from './zip';
import { parseXml, documentElement, type XmlElement } from './xml';

export const MAX_FILE_BYTES = 64 * 1024 * 1024;
export type OfficeKind = 'docx' | 'pptx' | 'xlsx';

export interface OpenedPackage {
  kind: OfficeKind;
  entries: Map<string, Buffer>;
  /** Parsed XML parts, cached. */
  xml(name: string): XmlElement | undefined;
  text(name: string): string | undefined;
  has(name: string): boolean;
  macros: boolean;
}

export type OpenResult = { ok: true; pkg: OpenedPackage } | { ok: false; code: ZipRefusal | 'unknown_kind' | 'legacy' | 'large'; reason: string };

const KIND_MARK: Record<OfficeKind, string> = { docx: 'word/document.xml', pptx: 'ppt/presentation.xml', xlsx: 'xl/workbook.xml' };

export function openPackage(buffer: Buffer, expected?: OfficeKind): OpenResult {
  if (buffer.length > MAX_FILE_BYTES) return { ok: false, code: 'large', reason: `the file is larger than ${MAX_FILE_BYTES >> 20} MB` };
  // Office's own encrypted files and the old binary formats are OLE containers, not ZIP packages.
  if (buffer.length >= 8 && buffer.readUInt32BE(0) === 0xd0cf11e0) {
    return { ok: false, code: 'legacy', reason: 'it is password-protected, or an older binary format (.doc, .xls, .ppt). Save it again as .docx, .xlsx or .pptx' };
  }
  const zip = readZip(buffer);
  if (!zip.ok) return zip;
  const entries = zip.entries;
  const kind = (Object.keys(KIND_MARK) as OfficeKind[]).find((k) => entries.has(KIND_MARK[k]));
  if (!kind) return { ok: false, code: 'unknown_kind', reason: 'it is a ZIP file, but not a Word, PowerPoint or Excel document' };
  if (expected && expected !== kind) return { ok: false, code: 'unknown_kind', reason: `it is a ${kind} file, not ${expected}` };
  const cache = new Map<string, XmlElement | undefined>();
  const pkg: OpenedPackage = {
    kind,
    entries,
    xml(name) {
      if (!cache.has(name)) {
        const data = entries.get(name);
        cache.set(name, data ? documentElement(parseXml(data.toString('utf8'))) : undefined);
      }
      return cache.get(name);
    },
    text(name) {
      return entries.get(name)?.toString('utf8');
    },
    has: (name) => entries.has(name),
    macros: [...entries.keys()].some((n) => /vbaProject\.bin$/i.test(n)),
  };
  return { ok: true, pkg };
}

/** Parts of one kind, sorted by their number: slide2.xml after slide1.xml, not before. */
export function numberedParts(pkg: OpenedPackage, pattern: RegExp): string[] {
  return [...pkg.entries.keys()]
    .filter((n) => pattern.test(n))
    .sort((a, b) => (parseInt(a.match(/(\d+)\.xml$/)?.[1] ?? '0', 10) - parseInt(b.match(/(\d+)\.xml$/)?.[1] ?? '0', 10)));
}

export interface Rel {
  id: string;
  type: string;
  /** The archive path the relationship points at, resolved from the part that owns it. */
  target: string;
}

/** The relationships of one part, read from its _rels file. External targets are dropped: nothing is fetched. */
export function relsOf(pkg: OpenedPackage, partPath: string): Map<string, Rel> {
  const dir = partPath.includes('/') ? partPath.slice(0, partPath.lastIndexOf('/')) : '';
  const file = partPath.slice(dir.length ? dir.length + 1 : 0);
  const relsPath = `${dir ? `${dir}/` : ''}_rels/${file}.rels`;
  const out = new Map<string, Rel>();
  const root = pkg.xml(relsPath);
  if (!root) return out;
  for (const el of root.children) {
    if (!('name' in el) || el.name !== 'Relationship') continue;
    const attrs = Object.fromEntries(el.attrs);
    if (attrs.TargetMode === 'External') continue;
    const id = attrs.Id ?? '';
    const target = resolvePart(dir, attrs.Target ?? '');
    if (id && target) out.set(id, { id, type: attrs.Type ?? '', target });
  }
  return out;
}

/** Joins a relative target to the folder of its part and removes `.` and `..` segments. Returns '' for a path that leaves the package. */
export function resolvePart(dir: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const parts = (dir ? `${dir}/${target}` : target).split('/');
  const out: string[] = [];
  for (const part of parts) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (!out.length) return '';
      out.pop();
    } else out.push(part);
  }
  return out.join('/');
}
