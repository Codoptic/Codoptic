/**
 * Changes to a PowerPoint deck, in place: text in slides, slides added (as a copy of another), removed and moved.
 * Tracked changes are a Word feature, so a deck change is never tracked; the caller is told that.
 * A slide with a chart cannot be copied or removed yet, because its chart part would be shared or left behind.
 */
import { childElements, findAll, serializeXml, attr, type XmlElement } from '../office/xml';
import { slideParagraphs } from '../read/pptx';
import { EditError, type EditSession } from './session';
import { newRun, paragraphText, replaceUntracked, type Names } from './runs';
import type { Op } from './ops';

export const PPTX_NAMES: Names = { run: 'a:r', text: 'a:t' };
const PRES = 'ppt/presentation.xml';
const PRES_RELS = 'ppt/_rels/presentation.xml.rels';
const TYPES = '[Content_Types].xml';
const SLIDE_TYPE = 'application/vnd.openxmlformats-officedocument.presentationml.slide+xml';
const REL_SLIDE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide';

export interface PptxEditResult {
  done: string[];
  notTracked: string[];
}

interface RelEl {
  id: string;
  type: string;
  target: string;
  el: XmlElement;
}

/** The relationships of a part, read from the session, with their elements so they can be removed. */
function relsIn(session: EditSession, partPath: string): { rels: RelEl[]; root?: XmlElement; relsPath: string } {
  const dir = partPath.includes('/') ? partPath.slice(0, partPath.lastIndexOf('/')) : '';
  const file = partPath.slice(dir.length ? dir.length + 1 : 0);
  const relsPath = `${dir ? `${dir}/` : ''}_rels/${file}.rels`;
  const root = session.doc(relsPath);
  const rels = root ? findAll(root, 'Relationship').map((el) => ({ id: attr(el, 'Id') ?? '', type: attr(el, 'Type') ?? '', target: attr(el, 'Target') ?? '', el })) : [];
  return { rels, root, relsPath };
}

/** Slide part paths in presentation order. */
export function slideParts(session: EditSession): string[] {
  const pres = session.doc(PRES);
  if (!pres) return [];
  const rels = relsIn(session, PRES).rels;
  return findAll(pres, 'p:sldId')
    .map((el) => rels.find((r) => r.id === attr(el, 'r:id'))?.target ?? '')
    .map((t) => (t.startsWith('/') ? t.slice(1) : `ppt/${t}`));
}

function nextFree(session: EditSession, pattern: RegExp, prefix: (n: number) => string, base: number): string {
  let max = base;
  for (const name of session.entries.keys()) {
    const m = pattern.exec(name);
    if (m) max = Math.max(max, parseInt(m[1]!, 10));
  }
  return prefix(max + 1);
}

function slideAt(session: EditSession, number: number): { path: string; doc: XmlElement; index: number } {
  const list = slideParts(session);
  if (!Number.isInteger(number) || number < 1 || number > list.length) throw new EditError(`There is no slide ${number}. The deck has ${list.length} slides.`);
  const path = list[number - 1]!;
  const doc = session.doc(path);
  if (!doc) throw new EditError(`Slide ${number} could not be read.`);
  session.touch(path);
  return { path, doc, index: number };
}

function paragraphIn(session: EditSession, at: string): { p: XmlElement; parent: XmlElement; slide: number } {
  const m = /^s(\d+)\s+p(\d+)$/i.exec(at.trim());
  if (!m) throw new EditError(`"${at}" is not a slide paragraph. Use s2 p5.`);
  const slide = parseInt(m[1]!, 10);
  const { doc } = slideAt(session, slide);
  const hit = slideParagraphs(doc).find((e) => e.index === parseInt(m[2]!, 10));
  if (!hit) throw new EditError(`There is no paragraph ${at}.`);
  const parent = findParent(doc, hit.p);
  if (!parent) throw new EditError(`Paragraph ${at} has no parent.`);
  return { p: hit.p, parent, slide };
}

export function editDeck(session: EditSession, ops: Op[]): PptxEditResult {
  const done: string[] = [];
  const notTracked: string[] = ['Deck changes are not tracked. Tracked changes are for Word.'];
  for (const op of ops) {
    switch (op.op) {
      case 'set_text':
      case 'replace_text': {
        const { p } = paragraphIn(session, op.at);
        if (op.op === 'set_text') {
          replaceUntracked(p, PPTX_NAMES, 0, paragraphText(p, PPTX_NAMES).length, op.text);
          done.push(`Replaced the text of ${op.at}.`);
        } else {
          const live = paragraphText(p, PPTX_NAMES);
          const hit = live.indexOf(op.find);
          if (hit < 0) throw new EditError(`"${op.find}" was not found in ${op.at}.`);
          replaceUntracked(p, PPTX_NAMES, hit, hit + op.find.length, op.text);
          done.push(`Replaced "${op.find}" with "${op.text}" in ${op.at}.`);
        }
        break;
      }
      case 'insert_paragraph': {
        const { p, parent } = paragraphIn(session, op.after);
        const clone = structuredClone(p);
        const firstRun = childElements(p, 'a:r')[0];
        const rPr = firstRun ? childElements(firstRun, 'a:rPr')[0] : undefined;
        clone.children = clone.children.filter((c) => 'name' in c && c.name === 'a:pPr');
        clone.children.push(newRun(PPTX_NAMES, op.text, rPr));
        parent.children.splice(parent.children.indexOf(p) + 1, 0, clone);
        done.push(`Added a paragraph after ${op.after}.`);
        break;
      }
      case 'delete_paragraph': {
        const { p, parent } = paragraphIn(session, op.at);
        parent.children.splice(parent.children.indexOf(p), 1);
        done.push(`Deleted ${op.at}.`);
        break;
      }
      case 'move_paragraph': {
        const a = paragraphIn(session, op.at);
        const b = paragraphIn(session, op.after);
        if (a.parent !== b.parent) throw new EditError(`${op.at} and ${op.after} are not in the same shape, so the paragraph cannot be moved between them.`);
        a.parent.children.splice(a.parent.children.indexOf(a.p), 1);
        a.parent.children.splice(a.parent.children.indexOf(b.p) + 1, 0, a.p);
        done.push(`Moved ${op.at} after ${op.after}.`);
        break;
      }
      case 'add_slide': {
        const list = slideParts(session);
        const source = op.copy ?? op.after ?? list.length;
        const from = slideAt(session, source);
        const { rels } = relsIn(session, from.path);
        if (rels.some((r) => /\/chart$/.test(r.type))) throw new EditError(`Slide ${source} has a chart, so it cannot be copied yet. Add a blank slide or copy a slide without a chart.`);
        const newPath = nextFree(session, /^ppt\/slides\/slide(\d+)\.xml$/, (n) => `ppt/slides/slide${n}.xml`, 0);
        session.put(newPath, serializeXml(session.root(from.path)!));
        const fromRelsPath = `ppt/slides/_rels/${from.path.split('/').pop()}.rels`;
        const sourceRels = session.entries.get(fromRelsPath)?.toString('utf8');
        if (sourceRels) {
          const kept = sourceRels.replace(/<Relationship\b[^>]*notesSlide[^>]*\/>/g, '');
          session.put(`ppt/slides/_rels/${newPath.split('/').pop()}.rels`, kept);
        }
        addContentType(session, `/${newPath}`, SLIDE_TYPE);
        const presRels = session.doc(PRES_RELS);
        const rid = `rId${nextNumber(presRels, 'Id', /^rId(\d+)$/) + 1}`;
        presRels?.children.push(relElement(rid, REL_SLIDE, `slides/${newPath.split('/').pop()}`));
        session.touch(PRES_RELS);
        const pres = session.doc(PRES)!;
        const list2 = findAll(pres, 'p:sldIdLst')[0]!;
        const id = Math.max(255, ...findAll(pres, 'p:sldId').map((el) => parseInt(attr(el, 'id') ?? '0', 10))) + 1;
        const newId = elementOf('p:sldId', [['id', String(id)], ['r:id', rid]]);
        const after = op.after === undefined ? list.length : op.after;
        const items = childElements(list2, 'p:sldId');
        const anchor = after === 0 ? undefined : items[after - 1];
        if (anchor) list2.children.splice(list2.children.indexOf(anchor) + 1, 0, newId);
        else list2.children.splice(list2.children.indexOf(items[0] ?? list2.children[0]!), 0, newId);
        session.touch(PRES);
        done.push(`Added slide ${after + 1}, a copy of slide ${source}.`);
        break;
      }
      case 'delete_slide': {
        const { path } = slideAt(session, op.slide);
        const { rels } = relsIn(session, path);
        if (rels.some((r) => /\/chart$/.test(r.type))) throw new EditError(`Slide ${op.slide} has a chart, so it cannot be removed yet.`);
        const pres = session.doc(PRES)!;
        const list2 = findAll(pres, 'p:sldIdLst')[0]!;
        const entry = childElements(list2, 'p:sldId')[op.slide - 1]!;
        const rid = attr(entry, 'r:id');
        list2.children.splice(list2.children.indexOf(entry), 1);
        session.touch(PRES);
        const presRels = session.doc(PRES_RELS);
        const relEl = presRels ? findAll(presRels, 'Relationship').find((el) => attr(el, 'Id') === rid) : undefined;
        if (presRels && relEl) presRels.children.splice(presRels.children.indexOf(relEl), 1);
        session.touch(PRES_RELS);
        for (const r of rels) if (/notesSlide$/.test(r.type)) removePart(session, r.target);
        removePart(session, path);
        removeContentType(session, `/${path}`);
        done.push(`Removed slide ${op.slide}.`);
        break;
      }
      case 'move_slide': {
        const list = slideParts(session);
        if (op.to < 1 || op.to > list.length) throw new EditError(`Slide ${op.to} is not in the deck (it has ${list.length}).`);
        slideAt(session, op.slide);
        const pres = session.doc(PRES)!;
        const list2 = findAll(pres, 'p:sldIdLst')[0]!;
        const items = childElements(list2, 'p:sldId');
        const [moving] = items.splice(op.slide - 1, 1);
        items.splice(op.to - 1, 0, moving!);
        list2.children = items;
        session.touch(PRES);
        done.push(`Moved slide ${op.slide} to position ${op.to}.`);
        break;
      }
      case 'fill': {
        for (const path of slideParts(session)) {
          const doc = session.doc(path);
          if (!doc) continue;
          for (const entry of slideParagraphs(doc)) {
            for (const [key, value] of Object.entries(op.values)) {
              const token = `{{${key}}}`;
              for (let guard = 0; guard < 50; guard++) {
                const live = paragraphText(entry.p, PPTX_NAMES);
                const hit = live.indexOf(token);
                if (hit < 0) break;
                replaceUntracked(entry.p, PPTX_NAMES, hit, hit + token.length, value);
              }
            }
          }
          session.touch(path);
        }
        done.push(`Filled ${Object.keys(op.values).length} blank(s).`);
        break;
      }
      default:
        throw new EditError(`${op.op} does not apply to a deck.`);
    }
  }
  return { done, notTracked };
}

/** The element that holds `target` (its parent), found by searching the tree. */
export function findParent(root: XmlElement, target: XmlElement): XmlElement | undefined {
  for (const kid of root.children) {
    if (!('name' in kid)) continue;
    if (kid === target) return root;
    const deeper = findParent(kid, target);
    if (deeper) return deeper;
  }
  return undefined;
}

function nextNumber(root: XmlElement | undefined, attrName: string, pattern: RegExp): number {
  if (!root) return 0;
  let max = 0;
  for (const el of findAll(root, 'Relationship')) {
    const m = pattern.exec(attr(el, attrName) ?? '');
    if (m) max = Math.max(max, parseInt(m[1]!, 10));
  }
  return max;
}

function elementOf(name: string, attrs: [string, string][]): XmlElement {
  return { name, attrs: attrs.map(([k, v]) => [k, v] as [string, string]), children: [], selfClosing: true };
}

function relElement(id: string, type: string, target: string): XmlElement {
  return elementOf('Relationship', [['Id', id], ['Type', type], ['Target', target]]);
}

function addContentType(session: EditSession, partName: string, type: string): void {
  const types = session.root(TYPES);
  if (!types) return;
  const doc = session.doc(TYPES)!;
  doc.children.push(elementOf('Override', [['PartName', partName], ['ContentType', type]]));
  session.touch(TYPES);
}

function removeContentType(session: EditSession, partName: string): void {
  const doc = session.doc(TYPES);
  if (!doc) return;
  doc.children = doc.children.filter((c) => !('name' in c) || attr(c, 'PartName') !== partName);
  session.touch(TYPES);
}

/** Removes a part, its own relationships file and its content type entry. */
function removePart(session: EditSession, path: string): void {
  const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
  const file = path.slice(dir.length ? dir.length + 1 : 0);
  session.remove(path);
  session.remove(`${dir ? `${dir}/` : ''}_rels/${file}.rels`);
  removeContentType(session, `/${path}`);
}

export { REL_SLIDE };
