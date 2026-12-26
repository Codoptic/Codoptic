/**
 * A conservative POSIX shell command-line analyser, used to decide whether a model-written command
 * may run. It does not execute or expand anything. It splits a line into simple commands (on
 * `&&`, `||`, `;`, `|`, `|&`, `&`, newlines and subshell/group brackets), strips redirections and
 * leading `VAR=value` assignments, and collects the text of every command substitution
 * (`$(...)`, backticks, `<(...)`, `>(...)`) so those can be analysed too.
 *
 * Anything it cannot read with certainty (unbalanced quotes, a command name built from a variable or
 * a substitution, `eval`-like constructs) makes `ok` false, and the policy then asks rather than
 * guesses. Same approach as OpenCode's shell scanner (packages/core/src/shell/scan.ts): a hand-written
 * scanner, not a full grammar.
 */

export interface Redirect {
  /** The operator as written, e.g. ">", ">>", "2>", "&>", "<", "<<<". */
  op: string;
  /** The target word (a file path, a descriptor like "&1", or a here-doc delimiter). */
  target: string;
}

export interface SimpleCommand {
  /** argv with assignments and redirections removed; quotes resolved. */
  argv: string[];
  /** Leading NAME=value assignments. */
  assignments: string[];
  redirects: Redirect[];
  /** True when the command name contains a variable or substitution, so it cannot be judged. */
  dynamicName: boolean;
}

/** `bodies`: where here-document text starts and ends in the line. It is input for a command, not part of one. */
export type ShellAnalysis =
  | { ok: true; commands: SimpleCommand[]; substitutions: string[]; operators: string[]; bodies: Array<[number, number]>; background: boolean }
  | { ok: false; reason: string; commands: SimpleCommand[]; substitutions: string[]; operators: string[]; bodies: Array<[number, number]> };

const CONTROL_OPERATORS = ['&&', '||', '|&', ';;', '|', ';', '&'];
const REDIRECT_RE = /^(\d*|&)(>>|>\||>&|>|<<<|<<-|<<|<>|<&|<)/;

interface Word {
  text: string;
  /** True when any part came from a $var, ${...} or substitution (outside single quotes). */
  dynamic: boolean;
  /** True when the word was quoted at all (so "&&" inside quotes is a literal). */
  quoted: boolean;
}

/**
 * Read a $(...) or <(...) body starting just after the opening "(", honouring nested parentheses and
 * quotes. Returns the body and the index after the closing ")", or null when unbalanced.
 */
function readParenBody(src: string, start: number): { body: string; end: number } | null {
  let depth = 1;
  let i = start;
  let quote: '"' | "'" | null = null;
  while (i < src.length) {
    const ch = src[i]!;
    if (quote) {
      if (ch === '\\' && quote === '"') i += 2;
      else {
        if (ch === quote) quote = null;
        i += 1;
      }
      continue;
    }
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) return { body: src.slice(start, i), end: i + 1 };
    }
    i += 1;
  }
  return null;
}

/**
 * The commands a here-document runs. With a bare delimiter the shell expands `$(...)` and backticks in the text before
 * the command reads it (26 Dec 2026: `cat <<EOF` with `$(rm -rf ...)` inside was allowed unasked). Null when one is not closed.
 */
function expandedIn(text: string): string[] | null {
  const found: string[] = [];
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '\\') i += 1;
    else if (text[i] === '`') {
      const close = text.indexOf('`', i + 1);
      if (close === -1) return null;
      found.push(text.slice(i + 1, close));
      i = close;
    } else if (text[i] === '$' && text[i + 1] === '(') {
      const arithmetic = text[i + 2] === '(';
      const body = readParenBody(text, i + 2);
      if (!body) return null;
      // Arithmetic can hold a substitution of its own.
      if (arithmetic) {
        const inner = expandedIn(body.body);
        if (!inner) return null;
        found.push(...inner);
      } else found.push(body.body);
      i = body.end - 1;
    }
  }
  return found;
}

export function analyzeShellCommand(line: string): ShellAnalysis {
  const bodies: Array<[number, number]> = [];
  const commands: SimpleCommand[] = [];
  const substitutions: string[] = [];
  const operators: string[] = [];
  let failure: string | null = null;

  let words: Word[] = [];
  let current: Word | null = null;
  let pendingHeredocs: Array<{ delimiter: string; literal: boolean }> = [];

  const pushWord = () => {
    if (current) words.push(current);
    current = null;
  };
  const word = (): Word => (current ??= { text: '', dynamic: false, quoted: false });
  const endCommand = () => {
    pushWord();
    if (!words.length) return;
    const cmd: SimpleCommand = { argv: [], assignments: [], redirects: [], dynamicName: false };
    for (let index = 0; index < words.length; index += 1) {
      const w = words[index]!;
      const redirect = !w.quoted ? REDIRECT_RE.exec(w.text) : null;
      if (redirect) {
        const op = redirect[0];
        let target = w.text.slice(op.length);
        let literal = false;
        if (!target && index + 1 < words.length) {
          index += 1;
          target = words[index]!.text;
          literal = words[index]!.quoted;
        }
        cmd.redirects.push({ op, target });
        if (op.startsWith('<<') && op !== '<<<') pendingHeredocs.push({ delimiter: target.replace(/^['"]|['"]$/g, ''), literal });
        continue;
      }
      if (!cmd.argv.length && !w.quoted && /^[A-Za-z_][A-Za-z0-9_]*=/.test(w.text)) {
        cmd.assignments.push(w.text);
        continue;
      }
      if (!cmd.argv.length && w.dynamic) cmd.dynamicName = true;
      cmd.argv.push(w.text);
    }
    if (cmd.argv.length || cmd.redirects.length || cmd.assignments.length) commands.push(cmd);
    words = [];
  };

  let i = 0;
  while (i < line.length) {
    const ch = line[i]!;

    // Here-document bodies: after the line that opened them, skip until each delimiter line.
    if (ch === '\n') endCommand();
    if (ch === '\n' && pendingHeredocs.length) {
      let cursor = i + 1;
      for (const { delimiter, literal } of pendingHeredocs) {
        let found = false;
        const from = cursor;
        let to = cursor;
        while (cursor <= line.length) {
          const next = line.indexOf('\n', cursor);
          const lineEnd = next === -1 ? line.length : next;
          const text = line.slice(cursor, lineEnd).replace(/^\t+/, '');
          to = cursor;
          cursor = lineEnd + 1;
          if (text === delimiter) {
            found = true;
            break;
          }
          if (next === -1) break;
        }
        if (!found) failure ??= `here-document "${delimiter}" is not terminated`;
        else bodies.push([from, to]);
        const inner = literal ? [] : expandedIn(line.slice(from, found ? to : line.length));
        if (inner) substitutions.push(...inner);
        else failure ??= 'an unclosed substitution in a here-document';
      }
      pendingHeredocs = [];
      i = cursor;
      continue;
    }

    if (ch === '\\') {
      if (line[i + 1] === '\n') {
        i += 2;
        continue;
      }
      word().text += line[i + 1] ?? '';
      i += 2;
      continue;
    }
    if (ch === "'") {
      const close = line.indexOf("'", i + 1);
      if (close === -1) {
        failure ??= 'unbalanced single quote';
        word().text += line.slice(i + 1);
        i = line.length;
        continue;
      }
      const w = word();
      w.text += line.slice(i + 1, close);
      w.quoted = true;
      i = close + 1;
      continue;
    }
    if (ch === '"') {
      const w = word();
      w.quoted = true;
      let j = i + 1;
      let closed = false;
      while (j < line.length) {
        const c = line[j]!;
        if (c === '\\' && j + 1 < line.length) {
          const n = line[j + 1]!;
          w.text += '$`"\\\n'.includes(n) ? n : `\\${n}`;
          j += 2;
          continue;
        }
        if (c === '"') {
          closed = true;
          j += 1;
          break;
        }
        if (c === '$' && line[j + 1] === '(') {
          const body = line[j + 2] === '(' ? readParenBody(line, j + 3) : readParenBody(line, j + 2);
          if (!body) {
            failure ??= 'unbalanced $( in double quotes';
            j = line.length;
            break;
          }
          if (line[j + 2] !== '(') substitutions.push(body.body);
          w.dynamic = true;
          w.text += '$(…)';
          j = line[j + 2] === '(' ? body.end + 1 : body.end;
          continue;
        }
        if (c === '`') {
          const close = line.indexOf('`', j + 1);
          if (close === -1) {
            failure ??= 'unbalanced backtick';
            j = line.length;
            break;
          }
          substitutions.push(line.slice(j + 1, close));
          w.dynamic = true;
          w.text += '`…`';
          j = close + 1;
          continue;
        }
        if (c === '$' && /[A-Za-z_{@*#?$!0-9-]/.test(line[j + 1] ?? '')) w.dynamic = true;
        w.text += c;
        j += 1;
      }
      if (!closed) failure ??= 'unbalanced double quote';
      i = j;
      continue;
    }
    if (ch === '`') {
      const close = line.indexOf('`', i + 1);
      if (close === -1) {
        failure ??= 'unbalanced backtick';
        i = line.length;
        continue;
      }
      substitutions.push(line.slice(i + 1, close));
      const w = word();
      w.dynamic = true;
      w.text += '`…`';
      i = close + 1;
      continue;
    }
    if (ch === '$' && line[i + 1] === '(') {
      const arithmetic = line[i + 2] === '(';
      const body = readParenBody(line, i + 2);
      if (!body) {
        failure ??= 'unbalanced $(';
        i = line.length;
        continue;
      }
      if (!arithmetic) substitutions.push(body.body);
      const w = word();
      w.dynamic = true;
      w.text += arithmetic ? '$((…))' : '$(…)';
      i = body.end;
      continue;
    }
    if ((ch === '<' || ch === '>') && line[i + 1] === '(' && !current) {
      const body = readParenBody(line, i + 2);
      if (!body) {
        failure ??= 'unbalanced process substitution';
        i = line.length;
        continue;
      }
      substitutions.push(body.body);
      words.push({ text: `${ch}(…)`, dynamic: true, quoted: true });
      i = body.end;
      continue;
    }
    if (ch === '$' && /[A-Za-z_{@*#?$!0-9-]/.test(line[i + 1] ?? '')) {
      const w = word();
      w.dynamic = true;
      w.text += ch;
      i += 1;
      continue;
    }
    if (ch === '#' && !current) {
      const nl = line.indexOf('\n', i);
      i = nl === -1 ? line.length : nl;
      continue;
    }
    if (ch === ' ' || ch === '\t') {
      pushWord();
      i += 1;
      continue;
    }
    if (ch === '\n') {
      endCommand();
      operators.push('\n');
      i += 1;
      continue;
    }
    if (ch === '(' || ch === ')' || ((ch === '{' || ch === '}') && !current && (line[i + 1] === undefined || /\s|;/.test(line[i + 1]!)))) {
      endCommand();
      operators.push(ch);
      i += 1;
      continue;
    }
    // A redirection operator may follow a descriptor digit glued to it ("2>&1"); keep it in one word.
    if (ch === '>' || ch === '<') {
      const rest = line.slice(i);
      const m = /^(>>|>\||>&|>|<<<|<<-|<<|<>|<&|<)/.exec(rest)!;
      const glued = current && /^(\d+|&)$/.test((current as Word).text) ? (current as Word).text : '';
      if (current && !glued) pushWord();
      const op = glued + m[0];
      current = null;
      i += m[0].length;
      // Optional spaces, then the target word is read as the next word by the normal loop.
      words.push({ text: op, dynamic: false, quoted: false });
      continue;
    }
    if (ch === '&' && line[i + 1] === '>') {
      pushWord();
      const op = line[i + 2] === '>' ? '&>>' : '&>';
      words.push({ text: op, dynamic: false, quoted: false });
      i += op.length;
      continue;
    }
    const op = CONTROL_OPERATORS.find((candidate) => line.startsWith(candidate, i));
    if (op) {
      endCommand();
      operators.push(op);
      i += op.length;
      continue;
    }
    word().text += ch;
    i += 1;
  }
  endCommand();
  if (pendingHeredocs.length) failure ??= `here-document "${pendingHeredocs[0]!.delimiter}" has no body`;

  const background = operators[operators.length - 1] === '&' || operators.includes('&');
  if (failure) return { ok: false, reason: failure, commands, substitutions, operators, bodies };
  if (commands.some((cmd) => cmd.dynamicName)) return { ok: false, reason: 'a command name is built from a variable or substitution', commands, substitutions, operators, bodies };
  return { ok: true, commands, substitutions, operators, bodies, background };
}
