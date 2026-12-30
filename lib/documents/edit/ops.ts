/**
 * The edit vocabulary. One list of operations serves Word, PowerPoint and Excel; each format takes the ones that apply
 * and refuses the rest with a plain reason. Locators are short: "p7" (Word paragraph), "t1 r2 c3" (Word table cell),
 * "t1 r2" (Word table row), "s2 p5" (slide 2, paragraph 5), "s2" (slide), and a sheet name plus row or cell for Excel.
 */
export type CellValue = string | number;

export type Op =
  | { op: 'set_text'; at: string; text: string }
  | { op: 'replace_text'; at: string; find: string; text: string; all?: boolean }
  | { op: 'insert_paragraph'; after: string; text: string }
  | { op: 'delete_paragraph'; at: string }
  | { op: 'move_paragraph'; at: string; after: string }
  | { op: 'add_row'; at?: string; sheet?: string; row?: number; values: CellValue[] }
  | { op: 'delete_row'; at?: string; sheet?: string; row?: number }
  | { op: 'insert_row'; sheet: string; row: number; values?: CellValue[] }
  | { op: 'set_cell'; sheet: string; ref: string; value: CellValue }
  | { op: 'add_slide'; after?: number; copy?: number }
  | { op: 'delete_slide'; slide: number }
  | { op: 'move_slide'; slide: number; to: number }
  | { op: 'fill'; values: Record<string, string> };

export const OP_NAMES = ['set_text', 'replace_text', 'insert_paragraph', 'delete_paragraph', 'move_paragraph', 'add_row', 'delete_row', 'insert_row', 'set_cell', 'add_slide', 'delete_slide', 'move_slide', 'fill'] as const;

export const MAX_OPS = 200;

const str = (v: unknown): v is string => typeof v === 'string';
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isValue = (v: unknown): v is CellValue => str(v) || num(v);

/** Checks every operation's shape. Returns the operations, or the first problem found. */
export function parseOps(raw: unknown): { ok: true; ops: Op[] } | { ok: false; reason: string } {
  if (!Array.isArray(raw) || raw.length === 0) return { ok: false, reason: 'send at least one operation in `ops`.' };
  if (raw.length > MAX_OPS) return { ok: false, reason: `at most ${MAX_OPS} operations at a time.` };
  const ops: Op[] = [];
  for (let i = 0; i < raw.length; i++) {
    const o = raw[i] as Record<string, unknown>;
    const at = `operation ${i + 1}`;
    if (!o || typeof o !== 'object') return { ok: false, reason: `${at} is not an object.` };
    const name = o.op;
    const need = (cond: boolean, what: string) => (cond ? undefined : `${at} (${String(name)}) needs ${what}.`);
    let problem: string | undefined;
    switch (name) {
      case 'set_text': problem = need(str(o.at) && str(o.text), '"at" and "text"'); break;
      case 'replace_text': problem = need(str(o.at) && str(o.find) && str(o.text), '"at", "find" and "text"'); break;
      case 'insert_paragraph': problem = need(str(o.after) && str(o.text), '"after" and "text"'); break;
      case 'delete_paragraph': problem = need(str(o.at), '"at"'); break;
      case 'move_paragraph': problem = need(str(o.at) && str(o.after), '"at" and "after"'); break;
      case 'add_row': problem = need(Array.isArray(o.values) && o.values.every(isValue) && (str(o.at) || str(o.sheet)), '"at" (Word table row) or "sheet" (Excel), and "values"'); break;
      case 'delete_row': problem = need(str(o.at) || (str(o.sheet) && num(o.row)), '"at" (Word) or "sheet" and "row" (Excel)'); break;
      case 'insert_row': problem = need(str(o.sheet) && num(o.row), '"sheet" and "row"'); break;
      case 'set_cell': problem = need(str(o.sheet) && str(o.ref) && isValue(o.value), '"sheet", "ref" and "value"'); break;
      case 'add_slide': problem = o.after === undefined || num(o.after) ? undefined : `${at} (add_slide) "after" must be a slide number.`; break;
      case 'delete_slide': problem = need(num(o.slide), '"slide" (a number)'); break;
      case 'move_slide': problem = need(num(o.slide) && num(o.to), '"slide" and "to" (numbers)'); break;
      case 'fill': problem = need(!!o.values && typeof o.values === 'object' && Object.values(o.values as object).every(str), '"values", a map of names to text'); break;
      default: problem = `${at} has an unknown operation "${String(name)}". Use one of: ${OP_NAMES.join(', ')}.`;
    }
    if (problem) return { ok: false, reason: problem };
    ops.push(o as unknown as Op);
  }
  return { ok: true, ops };
}
