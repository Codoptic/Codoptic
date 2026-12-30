/**
 * Changes to a Word document, in place: paragraphs, table rows and named blanks. With `track`, text changes are tracked
 * as Codoptic, so the person can accept or refuse each one in Word. Moves and row changes are not tracked; the caller
 * is told which changes were not.
 */
import { wordParagraphs, type WordParagraph } from '../read/word';
import { childElements, type XmlElement } from '../office/xml';
import { EditError, type EditSession } from './session';
import { newRun, nextRevisionId, paragraphText, replaceTracked, replaceUntracked, type Names } from './runs';
import type { Op } from './ops';

export const WORD_NAMES: Names = { run: 'w:r', text: 'w:t', skipInside: 'w:del', deletedText: 'w:delText' };
const BODY = 'word/document.xml';

export interface WordEditOptions {
  track: boolean;
  author: string;
  date: string;
}

export interface WordEditResult {
  done: string[];
  notTracked: string[];
}

export function parseWordLocator(at: string): { kind: 'p'; index: number } | { kind: 'cell'; table: number; row: number; col: number } | { kind: 'row'; table: number; row: number } | undefined {
  const p = /^p(\d+)$/i.exec(at.trim());
  if (p) return { kind: 'p', index: parseInt(p[1]!, 10) };
  const cell = /^t(\d+)\s+r(\d+)\s+c(\d+)$/i.exec(at.trim());
  if (cell) return { kind: 'cell', table: parseInt(cell[1]!, 10), row: parseInt(cell[2]!, 10), col: parseInt(cell[3]!, 10) };
  const row = /^t(\d+)\s+r(\d+)$/i.exec(at.trim());
  if (row) return { kind: 'row', table: parseInt(row[1]!, 10), row: parseInt(row[2]!, 10) };
  return undefined;
}

/** Top-level tables in the body, in the order the reader numbers them. */
export function wordTables(doc: XmlElement): XmlElement[] {
  const tables: XmlElement[] = [];
  const walk = (el: XmlElement) => {
    for (const kid of childElements(el)) {
      if (kid.name === 'w:tbl') tables.push(kid);
      else if (kid.name === 'w:sdt') {
        const content = childElements(kid, 'w:sdtContent')[0];
        if (content) walk(content);
      }
    }
  };
  const body = childElements(doc, 'w:body')[0];
  if (body) walk(body);
  return tables;
}

function paragraphOf(list: WordParagraph[], at: string): WordParagraph {
  const loc = parseWordLocator(at);
  if (!loc) throw new EditError(`"${at}" is not a place in the document. Use p7, t1 r2 c3 or t1 r2.`);
  if (loc.kind === 'p') {
    const hit = list.find((e) => e.index === loc.index);
    if (!hit) throw new EditError(`There is no paragraph ${at}. The document has ${list.length} paragraphs.`);
    return hit;
  }
  if (loc.kind !== 'cell') throw new EditError(`"${at}" names a row, not a paragraph.`);
  const hit = list.find((e) => e.table && e.table.table === loc.table && e.table.row === loc.row && e.table.col === loc.col);
  if (!hit) throw new EditError(`There is no table cell ${at}.`);
  return hit;
}

/**
 * Says where similar wording was left as it was, so the person can decide: "Waiting list of forty households" is not
 * changed when "Forty households" is. Compared ignoring case and spacing, and only for wording of at least six characters.
 */
function leftAlone(done: string[], list: WordParagraph[], changedIndex: number, wanted: string): void {
  const needle = wanted.replace(/\s+/g, ' ').trim().toLowerCase();
  if (needle.length < 6) return;
  const found = list
    .filter((entry) => entry.index !== changedIndex)
    .filter((entry) => paragraphText(entry.p, WORD_NAMES).replace(/\s+/g, ' ').toLowerCase().includes(needle))
    .map((entry) => `p${entry.index} "${paragraphText(entry.p, WORD_NAMES).replace(/\s+/g, ' ').trim().slice(0, 80)}"`);
  if (found.length) done.push(`Left as they were, because they hold similar wording: ${found.join('; ')}. Say if any should change too.`);
}

function tracking(opts: WordEditOptions, p: XmlElement, start: number, end: number, text: string): void {
  if (opts.track) replaceTracked(p, WORD_NAMES, start, end, text, opts.author, opts.date);
  else replaceUntracked(p, WORD_NAMES, start, end, text);
}

export function editWordDocument(session: EditSession, ops: Op[], opts: WordEditOptions): WordEditResult {
  const doc = session.doc(BODY);
  if (!doc) throw new EditError('the document has no body');
  session.touch(BODY);
  const done: string[] = [];
  const notTracked: string[] = [];
  for (const op of ops) {
    const list = wordParagraphs(doc);
    switch (op.op) {
      case 'set_text': {
        const hit = paragraphOf(list, op.at);
        const before = paragraphText(hit.p, WORD_NAMES);
        tracking(opts, hit.p, 0, before.length, op.text);
        done.push(`Replaced the text of ${op.at}.`);
        leftAlone(done, list, hit.index, before);
        break;
      }
      case 'replace_text': {
        const { p } = paragraphOf(list, op.at);
        let cursor = 0;
        let count = 0;
        for (;;) {
          const live = paragraphText(p, WORD_NAMES);
          const hit = live.indexOf(op.find, cursor);
          if (hit < 0) break;
          tracking(opts, p, hit, hit + op.find.length, op.text);
          cursor = hit + op.text.length;
          count += 1;
          if (!op.all) break;
        }
        if (!count) throw new EditError(`"${op.find}" was not found in ${op.at}.`);
        done.push(`Replaced ${count} "${op.find}" with "${op.text}" in ${op.at}.`);
        leftAlone(done, list, paragraphOf(list, op.at).index, op.find);
        break;
      }
      case 'insert_paragraph': {
        const ref = paragraphOf(list, op.after);
        const clone = structuredClone(ref.p);
        const pPr = childElements(clone, 'w:pPr');
        const firstRun = childElements(ref.p, 'w:r')[0];
        const rPr = firstRun ? childElements(firstRun, 'w:rPr')[0] : undefined;
        clone.children = pPr.slice(0, 1);
        const run = newRun(WORD_NAMES, op.text, rPr);
        if (opts.track) {
          clone.children.push({ name: 'w:ins', attrs: [['w:id', String(nextRevisionId())], ['w:author', opts.author], ['w:date', opts.date]], children: [run], selfClosing: false });
        } else clone.children.push(run);
        const index = ref.parent.children.indexOf(ref.p);
        ref.parent.children.splice(index + 1, 0, clone);
        done.push(`Added a paragraph after ${op.after}.`);
        break;
      }
      case 'delete_paragraph': {
        const target = paragraphOf(list, op.at);
        if (opts.track) {
          const total = paragraphText(target.p, WORD_NAMES).length;
          replaceTracked(target.p, WORD_NAMES, 0, total, '', opts.author, opts.date);
          done.push(`Deleted the text of ${op.at} as a tracked deletion.`);
        } else {
          const index = target.parent.children.indexOf(target.p);
          target.parent.children.splice(index, 1);
          done.push(`Deleted ${op.at}.`);
        }
        break;
      }
      case 'move_paragraph': {
        const moving = paragraphOf(list, op.at);
        const after = paragraphOf(list, op.after);
        if (moving.parent !== after.parent) throw new EditError(`${op.at} and ${op.after} are not in the same part of the document, so the paragraph cannot be moved between them.`);
        moving.parent.children.splice(moving.parent.children.indexOf(moving.p), 1);
        moving.parent.children.splice(moving.parent.children.indexOf(after.p) + 1, 0, moving.p);
        done.push(`Moved ${op.at} after ${op.after}.`);
        notTracked.push(`The move of ${op.at} is not tracked.`);
        break;
      }
      case 'add_row':
      case 'delete_row': {
        const loc = parseWordLocator(op.at ?? '');
        if (!loc || loc.kind !== 'row') throw new EditError(`"${op.at ?? ''}" is not a table row. Use t1 r2.`);
        const table = wordTables(doc)[loc.table - 1];
        if (!table) throw new EditError(`There is no table ${loc.table}.`);
        const rows = childElements(table, 'w:tr');
        const row = rows[loc.row - 1];
        if (!row) throw new EditError(`There is no row ${loc.row} in table ${loc.table}.`);
        if (op.op === 'delete_row') {
          table.children.splice(table.children.indexOf(row), 1);
          done.push(`Deleted row ${loc.row} of table ${loc.table}.`);
          notTracked.push(`The row removal is not tracked.`);
        } else {
          const clone = structuredClone(row);
          childElements(clone, 'w:tc').forEach((cell, i) => {
            const paras = childElements(cell, 'w:p');
            paras.slice(1).forEach((extra) => cell.children.splice(cell.children.indexOf(extra), 1));
            const first = paras[0];
            const value = op.values[i];
            if (first) {
              const total = paragraphText(first, WORD_NAMES).length;
              replaceUntracked(first, WORD_NAMES, 0, total, value === undefined ? '' : String(value));
            }
          });
          table.children.splice(table.children.indexOf(row) + 1, 0, clone);
          done.push(`Added a row after row ${loc.row} of table ${loc.table}.`);
          notTracked.push('The new row is not tracked.');
        }
        break;
      }
      case 'fill': {
        for (const entry of list) {
          for (const [key, value] of Object.entries(op.values)) {
            const token = `{{${key}}}`;
            let guard = 0;
            for (;;) {
              const live = paragraphText(entry.p, WORD_NAMES);
              const hit = live.indexOf(token);
              if (hit < 0 || guard++ > 50) break;
              tracking(opts, entry.p, hit, hit + token.length, value);
            }
          }
        }
        done.push(`Filled ${Object.keys(op.values).length} blank(s).`);
        break;
      }
      default:
        throw new EditError(`${op.op} does not apply to a Word document.`);
    }
  }
  return { done, notTracked };
}
