/**
 * Moves the cell references in formulas and charts when a row is inserted, the way Excel does: a reference to a row at or
 * below the insertion moves down by one, and a range grows when the row falls inside it. String literals are left alone,
 * and so are function names such as LOG10(. A reference to another sheet moves only when it names the sheet that changed.
 */
import { escapeXml, findAll, textContent, type XmlElement } from '../office/xml';

/** Optional sheet, then one cell or a range of two cells. Not part of a longer name. */
const REF = /(?<![A-Za-z0-9_.])((?:'(?:[^']|'')+'|[A-Za-z_][A-Za-z0-9_.]*)!)?(\$?)([A-Z]{1,3})(\$?)(\d+)(?::(\$?)([A-Z]{1,3})(\$?)(\d+))?(?![A-Za-z0-9_(!.])/g;
const STRING = /("(?:[^"]|"")*")/;

function sheetOf(prefix: string | undefined, formulaSheet: string): string {
  if (!prefix) return formulaSheet;
  return prefix.startsWith("'") ? prefix.slice(1, -2).replace(/''/g, "'") : prefix.slice(0, -1);
}

/** The formula with each reference to `target` at or below row `from` moved by `delta` rows. */
export function shiftFormula(formula: string, formulaSheet: string, target: string, from: number, delta: number): string {
  const moved = (row: number) => (row >= from ? row + delta : row);
  return formula
    .split(STRING)
    .map((piece, index) => {
      if (index % 2 === 1) return piece;
      return piece.replace(REF, (...m: unknown[]) => {
        const g = m as string[];
        const prefix = g[1];
        if (sheetOf(prefix, formulaSheet) !== target) return g[0]!;
        const first = `${g[2]}${g[3]}${g[4]}${moved(Number(g[5]))}`;
        if (g[7] === undefined) return `${prefix ?? ''}${first}`;
        return `${prefix ?? ''}${first}:${g[6]}${g[7]}${g[8]}${moved(Number(g[9]))}`;
      });
    })
    .join('');
}

/** Shifts the text of every formula element (or chart reference) in a part. Returns true when something changed. */
export function shiftElements(root: XmlElement, tag: string, formulaSheet: string, target: string, from: number, delta: number): boolean {
  let changed = false;
  for (const el of findAll(root, tag)) {
    const current = textContent(el);
    const next = shiftFormula(current, formulaSheet, target, from, delta);
    if (next !== current) {
      el.children = [{ raw: escapeXml(next) }];
      changed = true;
    }
  }
  return changed;
}
