/**
 * An editing session over one Office package. Parts are parsed only when a change needs them. Saving re-serialises the
 * changed parts and copies every other part's bytes unchanged, so styles, themes, pictures, charts, macros and
 * anything else that was not asked about stay exactly as they were.
 */
import type { OpenedPackage } from '../office/package';
import { writeZip } from '../office/zip';
import { documentElement, parseXml, serializeXml, type XmlElement } from '../office/xml';

/** Raised for an edit that cannot be made. The whole edit is then not saved. */
export class EditError extends Error {}

export class EditSession {
  readonly entries: Map<string, Buffer>;
  private readonly roots = new Map<string, XmlElement>();
  private readonly dirty = new Set<string>();

  constructor(readonly pkg: OpenedPackage) {
    this.entries = new Map(pkg.entries);
  }

  has(name: string): boolean {
    return this.entries.has(name);
  }

  /** The parsed part, with its XML declaration kept. Parsing happens once per session. */
  root(name: string): XmlElement | undefined {
    if (!this.roots.has(name)) {
      const data = this.entries.get(name);
      if (!data) return undefined;
      this.roots.set(name, parseXml(data.toString('utf8')));
    }
    return this.roots.get(name);
  }

  /** The document element of a part (for example w:document or p:presentation). */
  doc(name: string): XmlElement | undefined {
    const root = this.root(name);
    return root ? documentElement(root) : undefined;
  }

  /** Marks a parsed part as changed, so it is written back on save. */
  touch(name: string): void {
    this.dirty.add(name);
  }

  /** Adds or replaces a part from text. */
  put(name: string, text: string): void {
    this.entries.set(name, Buffer.from(text, 'utf8'));
    this.roots.delete(name);
    this.dirty.delete(name);
  }

  remove(name: string): void {
    this.entries.delete(name);
    this.roots.delete(name);
    this.dirty.delete(name);
  }

  /** The bytes of the whole package, with every changed part written back. */
  save(): Buffer {
    for (const name of this.dirty) {
      const root = this.roots.get(name);
      if (root) this.entries.set(name, Buffer.from(serializeXml(root), 'utf8'));
    }
    this.dirty.clear();
    return writeZip(this.entries);
  }
}
