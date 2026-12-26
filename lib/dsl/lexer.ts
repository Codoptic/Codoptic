/**
 * Codoptic DSL lexer.
 *
 * Grammar (informal):
 *   - Comments: `// ...` to end of line.
 *   - Declarations: `Name [k: v, k: v] { ... }` or `Name [props]`.
 *   - Edges:       `A > B`, `A < B`, `A <> B`, `A -- B`, `A => B`, with optional `: label`.
 *   - Edge operators MUST be surrounded by whitespace so identifiers can
 *     contain `|`, `&`, `(`, `)`, etc. (e.g. `Tables from DOCX | PDF`).
 *
 *   - Quoted text: `"Users, admins"` is one name, value or label, whatever it holds.
 *     Inside it `\\"` is a quote, `\\\\` a backslash and `\\n` a line break.
 *
 * The lexer is line-oriented for identifier scanning but produces a single
 * stream of tokens with precise `line` / `col` so Monaco diagnostics work.
 */

export type TokenKind =
  | 'IDENT'
  | 'LBRACE'
  | 'RBRACE'
  | 'LBRACKET'
  | 'RBRACKET'
  | 'COMMA'
  | 'COLON'
  | 'ARROW_FWD' // >
  | 'ARROW_BWD' // <
  | 'ARROW_BI' // <>
  | 'EDGE_DASH' // --
  | 'EDGE_FAT' // =>
  | 'COMMENT'
  | 'NEWLINE'
  | 'EOF';

export interface Token {
  kind: TokenKind;
  value: string;
  line: number; // 1-based
  col: number; // 1-based
  length: number;
  /** The text was in quotes, so it is text even when it reads as a number or as true. */
  quoted?: boolean;
  /** A double quote opened here and never closed on the line, so the name runs to the end of the line. */
  unclosedQuote?: boolean;
}

const EDGE_OPS: Array<{ src: string; kind: TokenKind }> = [
  { src: '<>', kind: 'ARROW_BI' },
  { src: '=>', kind: 'EDGE_FAT' },
  { src: '--', kind: 'EDGE_DASH' },
  { src: '>', kind: 'ARROW_FWD' },
  { src: '<', kind: 'ARROW_BWD' },
];

/** Characters that always terminate an identifier scan. */
const TERMINATORS = new Set(['[', ']', '{', '}', ',', ':']);

/** The source as the lexer counts its lines. A lone carriage return ends a line too: left inside one it matched no rule, and the scan never moved on. */
export function sourceLines(source: string): string[] {
  return source.replace(/\r\n?/g, '\n').split('\n');
}

const isSpace = (ch: string | undefined): boolean => ch === ' ' || ch === '\t';

function edgeOpAt(line: string, at: number): (typeof EDGE_OPS)[number] | undefined {
  if (at > 0 && !isSpace(line[at - 1])) return undefined;
  const op = EDGE_OPS.find((candidate) => line.startsWith(candidate.src, at));
  const after = op ? line[at + op.src.length] : undefined;
  return op && (after === undefined || isSpace(after)) ? op : undefined;
}

/**
 * Quoted text that starts at `start`, or null when it is not one: no closing quote on the line, or words directly after
 * it (`"Foo" bar`, `'tis the season'`), which stay an ordinary name.
 */
function readQuoted(line: string, start: number): { value: string; end: number } | null {
  const quote = line[start];
  if (quote !== '"' && quote !== "'") return null;
  let value = '';
  for (let i = start + 1; i < line.length; i += 1) {
    const ch = line[i]!;
    if (ch === '\\' && (line[i + 1] === quote || line[i + 1] === '\\' || line[i + 1] === 'n')) {
      i += 1;
      value += line[i] === 'n' ? '\n' : line[i];
      continue;
    }
    if (ch !== quote) {
      value += ch;
      continue;
    }
    let next = i + 1;
    while (isSpace(line[next])) next += 1;
    const follows = line[next];
    const closes = follows === undefined || TERMINATORS.has(follows) || line.startsWith('//', next) || edgeOpAt(line, next) !== undefined;
    return closes ? { value, end: i + 1 } : null;
  }
  return null;
}

export function lex(source: string): Token[] {
  const tokens: Token[] = [];
  const lines = sourceLines(source);

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx] ?? '';
    const lineNo = lineIdx + 1;
    let i = 0;

    while (i < line.length) {
      const ch = line[i]!;

      // Whitespace
      if (ch === ' ' || ch === '\t') {
        i++;
        continue;
      }

      // Comment to end of line
      if (ch === '/' && line[i + 1] === '/') {
        tokens.push({
          kind: 'COMMENT',
          value: line.slice(i),
          line: lineNo,
          col: i + 1,
          length: line.length - i,
        });
        i = line.length;
        break;
      }

      // Single-char structural tokens
      if (ch === '[') {
        tokens.push({ kind: 'LBRACKET', value: '[', line: lineNo, col: i + 1, length: 1 });
        i++;
        continue;
      }
      if (ch === ']') {
        tokens.push({ kind: 'RBRACKET', value: ']', line: lineNo, col: i + 1, length: 1 });
        i++;
        continue;
      }
      if (ch === '{') {
        tokens.push({ kind: 'LBRACE', value: '{', line: lineNo, col: i + 1, length: 1 });
        i++;
        continue;
      }
      if (ch === '}') {
        tokens.push({ kind: 'RBRACE', value: '}', line: lineNo, col: i + 1, length: 1 });
        i++;
        continue;
      }
      if (ch === ',') {
        tokens.push({ kind: 'COMMA', value: ',', line: lineNo, col: i + 1, length: 1 });
        i++;
        continue;
      }
      if (ch === ':') {
        tokens.push({ kind: 'COLON', value: ':', line: lineNo, col: i + 1, length: 1 });
        i++;
        continue;
      }

      // Edge operators — only valid when surrounded by whitespace OR at
      // line start/end. We check that the *previous* char is whitespace OR
      // we're at column 0, AND that the *next* char (after the operator)
      // is whitespace, ] / } / , / : / EOL. Otherwise treat as part of an
      // identifier.
      const opMatch = edgeOpAt(line, i);
      if (opMatch) {
        tokens.push({ kind: opMatch.kind, value: opMatch.src, line: lineNo, col: i + 1, length: opMatch.src.length });
        i += opMatch.src.length;
        continue;
      }

      const quoted = readQuoted(line, i);
      if (quoted) {
        tokens.push({ kind: 'IDENT', value: quoted.value, line: lineNo, col: i + 1, length: quoted.end - i, quoted: true });
        i = quoted.end;
        continue;
      }

      // Identifier: scan greedy until terminator, structural char, or edge op
      // (which must be preceded by whitespace). We trim trailing whitespace
      // from the captured name.
      const startCol = i;
      let end = i;
      while (end < line.length) {
        const c = line[end]!;
        if (TERMINATORS.has(c)) break;

        if (end > startCol && edgeOpAt(line, end)) break;

        // Comment start terminates identifier.
        if (c === '/' && line[end + 1] === '/') break;

        end++;
      }

      const raw = line.slice(startCol, end);
      const trimmed = raw.replace(/\s+$/, '');
      if (trimmed.length > 0) {
        const unclosedQuote = line[startCol] === '"' && line.indexOf('"', startCol + 1) === -1;
        tokens.push({
          kind: 'IDENT',
          value: trimmed,
          line: lineNo,
          col: startCol + 1,
          length: trimmed.length,
          ...(unclosedQuote ? { unclosedQuote: true } : {}),
        });
      }
      i = end;
    }

    tokens.push({
      kind: 'NEWLINE',
      value: '\n',
      line: lineNo,
      col: line.length + 1,
      length: 1,
    });
  }

  tokens.push({
    kind: 'EOF',
    value: '',
    line: lines.length,
    col: 1,
    length: 0,
  });

  return tokens;
}
