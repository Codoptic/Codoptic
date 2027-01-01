/**
 * Reads the edits of an edit_file call in the shapes models really send. Only what is beyond doubt is put right: nothing is
 * guessed about what the text should say, and an edit that still lacks its search or replace is left for the tool to refuse.
 */

const FIELDS = 'path|file_path|search|replace|old_string|new_string|reason|replaceAll|replace_all';
/** After a quote that ends a text: the next field of the same edit, or the end of the edit or the list. */
const ENDS_TEXT = new RegExp(`^\\s*(?:,\\s*"(?:${FIELDS})"\\s*:|\\}\\s*(?:,\\s*\\{|\\]|$))`);
const NAMES_FIELD = new RegExp(`^(?:${FIELDS})"\\s*:`);

/**
 * A JSON text whose code holds quotes that were not escaped. A quote ends a text only where a field or the end of the edit follows;
 * every other one belongs to the code. Null when the result is still not JSON.
 */
function parseWithLooseQuotes(text: string): unknown {
  let out = '';
  let inText = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (!inText) {
      out += char;
      if (char !== '"') continue;
      const name = NAMES_FIELD.exec(text.slice(index + 1, index + 40))?.[0];
      if (name) {
        out += name;
        index += name.length;
      } else inText = true;
    } else if (char === '\\' && index + 1 < text.length) {
      const next = text[index + 1]!;
      out += /["\\/bfnrtu]/.test(next) ? char + next : `\\\\${next}`;
      index += 1;
    } else if (char === '"') {
      const ends = ENDS_TEXT.test(text.slice(index + 1));
      out += ends ? '"' : '\\"';
      if (ends) inText = false;
    } else out += char === '\n' ? '\\n' : char === '\r' ? '\\r' : char === '\t' ? '\\t' : char;
  }
  try {
    return JSON.parse(out);
  } catch {
    return null;
  }
}

const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/**
 * One edit sent in pieces is put together: `[{path, search, replace}, {reason}]` and `[{path, search}, {replace}]`. Two pieces join
 * only when they name the same file, or one names none, and no field is given twice.
 */
function joinPieces(edits: unknown[]): unknown[] {
  const out: unknown[] = [];
  for (const edit of edits) {
    const last = out.at(-1);
    if (isObject(edit) && isObject(last)) {
      const whole = typeof edit.search === 'string' && typeof edit.replace === 'string';
      const samePath = edit.path === undefined || last.path === undefined || edit.path === last.path;
      const clash = Object.keys(edit).some((key) => key !== 'path' && last[key] !== undefined);
      const nothing = edit.search === undefined && edit.replace === undefined;
      if (!whole && samePath && !clash) {
        out[out.length - 1] = { ...last, ...edit, path: last.path ?? edit.path };
        continue;
      }
      // A second reason for an edit that has one changes no file.
      if (nothing && samePath && typeof last.search === 'string' && typeof last.replace === 'string') continue;
    }
    out.push(edit);
  }
  return out;
}

/**
 * An edit named with either pair of words is the same edit: old_string and new_string are the names the schema gives, and
 * search and replace are the names the tool has always read. Only a missing name is filled, from the other pair.
 */
export function withEditNames(edit: unknown): unknown {
  if (!isObject(edit)) return edit;
  const out: Record<string, unknown> = { ...edit };
  if (out.search === undefined && typeof out.old_string === 'string') out.search = out.old_string;
  if (out.replace === undefined && typeof out.new_string === 'string') out.replace = out.new_string;
  return out;
}

/** The edits of a call as a list, or null when what arrived is no list of edits. */
export function readEdits(value: unknown): unknown[] | null {
  let edits = value;
  if (typeof edits === 'string') {
    const text = edits.trim();
    if (!/^[[{]/.test(text)) return null;
    try {
      edits = JSON.parse(text);
    } catch {
      edits = parseWithLooseQuotes(text);
    }
  }
  if (isObject(edits)) edits = [edits];
  return Array.isArray(edits) ? joinPieces(edits).map(withEditNames) : null;
}
