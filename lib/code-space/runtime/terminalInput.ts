/**
 * The unfinished input of one terminal session, folded from what is written to it. A shell runs a command at the newline that
 * ends it, so every newline judges the logical line typed so far: a command sent in pieces, or continued with a backslash, a
 * quote, a heredoc, a pipe or a block, is judged whole and not line by line.
 */
export interface TypedInput {
  /** Finished physical lines of the command in progress, joined by newlines (a backslash continuation joins with none). */
  text: string;
  /** Heredoc bodies of the command in progress. They are judged with the command but are not scanned as shell text. */
  body: string;
  /** The physical line being typed, not yet ended. */
  line: string;
  /** False once a key was typed whose effect on the line cannot be known here (history, completion, cursor moves). */
  known: boolean;
  heredoc?: { end: string; dash: boolean };
  /** A cd, pushd or popd was typed into this session, so where a relative path lands is no longer known. */
  cdTyped?: boolean;
}

export interface TypedLine {
  text: string;
  known: boolean;
}

export function emptyTypedInput(): TypedInput {
  return { text: '', body: '', line: '', known: true };
}

/** Folds written input into the session's state. `completed` lists what must be judged before this input is written. */
export function foldTerminalInput(state: TypedInput, data: string): { state: TypedInput; completed: TypedLine[] } {
  const st: TypedInput = { ...state };
  const completed: TypedLine[] = [];
  for (let i = 0; i < data.length; i += 1) {
    const c = data[i]!;
    if (c === '\x1b') {
      // Escape sequences: history recall, cursor keys, Home and End. Their effect on the line is not modelled.
      st.known = false;
      const next = data[i + 1];
      if (next === '[') {
        i += 2;
        while (i < data.length && !/[@-~]/.test(data[i]!)) i += 1;
      } else {
        i += next === 'O' ? 2 : 1;
      }
      continue;
    }
    if (c === '\r' || c === '\n') {
      if (c === '\r' && data[i + 1] === '\n') i += 1;
      const line = endPhysicalLine(st);
      if (line) completed.push(line);
      continue;
    }
    if (c === '\x7f' || c === '\b') {
      if (st.line) st.line = st.line.slice(0, -1);
      else st.known = false;
      continue;
    }
    // Ctrl-U clears back to the start of the physical line; the cursor is taken to be at the end.
    if (c === '\x15') {
      st.line = '';
      continue;
    }
    // Ctrl-C discards the whole command in progress.
    if (c === '\x03') {
      reset(st);
      continue;
    }
    // Ctrl-D ends input on an empty line; on text it deletes a character.
    if (c === '\x04') {
      if (st.line || st.text) st.known = false;
      continue;
    }
    // Ctrl-W, Tab (completion) and other control keys change the line in ways not modelled here.
    if (c === '\x17' || c === '\t' || c < ' ') {
      st.known = false;
      continue;
    }
    st.line += c;
  }
  return { state: st, completed };
}

function reset(st: TypedInput): void {
  st.text = '';
  st.body = '';
  st.line = '';
  st.known = true;
  st.heredoc = undefined;
}

function endPhysicalLine(st: TypedInput): TypedLine | null {
  const current = st.line;
  st.line = '';
  if (st.heredoc) {
    st.body += `${current}\n`;
    const probe = st.heredoc.dash ? current.replace(/^\t+/, '') : current;
    if (probe !== st.heredoc.end) return null;
    st.heredoc = undefined;
    const emitted = { text: `${st.text}${st.body}`.replace(/\s+$/, ''), known: st.known };
    if (!shapeOf(st.text).continues) reset(st);
    return emitted;
  }
  const shape = shapeOf(`${st.text}${current}`);
  const text = shape.dangling ? `${st.text}${current}`.slice(0, -1) : `${st.text}${current}`;
  const emitted = text.trim() || !st.known ? { text, known: st.known } : null;
  const opener = /(?:^|[^<])<<(-?)[ \t]*(['"]?)([A-Za-z_][\w-]*)\2/.exec(current);
  if (opener) {
    st.heredoc = { end: opener[3]!, dash: opener[1] === '-' };
    st.text = `${text}\n`;
    return emitted;
  }
  if (shape.continues) {
    st.text = shape.dangling ? text : `${text}\n`;
  } else {
    if (typesCd(text)) st.cdTyped = true;
    reset(st);
  }
  return emitted;
}

export function typesCd(line: string): boolean {
  return /(?:^|[\s;&|(])(?:cd|pushd|popd)(?:\s|$)/.test(line);
}

/** A word that names a path relative to the folder the shell is in (not absolute, home, a variable or a flag). */
export function hasRelativePath(line: string): boolean {
  return line.split(/[\s;&|()<>]+/).some((raw) => {
    const word = raw.replace(/^["']|["']$/g, '');
    return word !== '' && !word.startsWith('-') && !/^[/~$`]/.test(word) && /[./]/.test(word);
  });
}

/** Whether the shell would still be waiting for more input after this text, judged from its shape rather than by parsing it. */
function shapeOf(text: string): { continues: boolean; dangling: boolean } {
  const trimmed = text.replace(/\s+$/, '');
  let bare = '';
  let quote: string | null = null;
  let dangling = false;
  for (let i = 0; i < trimmed.length; i += 1) {
    const c = trimmed[i]!;
    if (quote === "'") {
      if (c === "'") quote = null;
      continue;
    }
    if (c === '\\') {
      if (i + 1 >= trimmed.length) dangling = true;
      i += 1;
      continue;
    }
    if (quote) {
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      quote = c;
      continue;
    }
    bare += c;
  }
  const words = bare.split(/[\s;&|()]+/).filter(Boolean);
  const count = (token: string) => words.filter((word) => word === token).length;
  const keywordDepth =
    ['if', 'case', 'for', 'while', 'until', 'select'].reduce((sum, word) => sum + count(word), 0) -
    ['fi', 'esac', 'done'].reduce((sum, word) => sum + count(word), 0);
  const parens = (bare.match(/\(/g) ?? []).length - (bare.match(/\)/g) ?? []).length;
  const continues =
    quote !== null ||
    dangling ||
    /(\|\||&&|\|)$/.test(bare.trimEnd()) ||
    parens > 0 ||
    count('{') - count('}') > 0 ||
    keywordDepth > 0;
  return { continues, dangling };
}
