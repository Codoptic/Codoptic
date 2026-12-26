/**
 * Recursive-descent parser for the Codoptic DSL.
 *
 * Top-level statements:
 *   - Comment (passes through to AST so the formatter can preserve them)
 *   - GroupDecl: Name [props]? { statements } | Name { statements }
 *   - NodeDecl:  Name [props]?
 *   - EdgeDecl:  Source <op> Target (: label)? ([props])?
 *
 * Edge ops: >  <  <>  --  =>
 *
 * Disambiguation between NodeDecl and EdgeDecl:
 *   After parsing the first Name, if the next non-whitespace token is an
 *   edge operator (>, <, <>, --, =>), it's an edge. If it's `[` or `{` or
 *   newline, it's a node/group.
 */

import { lex, sourceLines, type Token } from './lexer';
import type { Diagnostic } from '../ir/types';
import {
  type Program,
  type Statement,
  type NodeDecl,
  type GroupDecl,
  type EdgeDecl,
  type NoteDecl,
  type FrameDecl,
  type FrameElseDecl,
  type FrameEndDecl,
  type PropList,
  type PropValue,
  type SrcSpan,
  spanOf,
} from './ast';

class ParseError extends Error {
  constructor(public diagnostic: Diagnostic) {
    super(diagnostic.message);
  }
}

/** Deeper nesting than any diagram can show; each level is a level of recursion here and in the compiler. */
const MAX_GROUP_DEPTH = 64;

const NOTE_LINE = /^note\s+(over|left\s+of|right\s+of)\s+(.+)$/i;
const FRAME_LINE = /^(alt|opt|loop|par|break|critical)(?:\s+(.*))?$/i;
const ELSE_LINE = /^else(?:\s+(.*))?$/i;
/** `alt [valid]`, `loop [every 5s]`, `else [no]`: one bracket with no `key:` in it is a condition, not a property list. */
const BRACKETED_FRAME = /^(alt|opt|loop|par|break|critical|else)\s*\[([^\]\[:{}]*)\]\s*(?:(?:\/\/|#).*)?$/i;

class Parser {
  private idx = 0;
  private depth = 0;
  /** Set by `diagram: sequence`. Only then are notes and frames read; every other source parses as before. */
  private sequence = false;
  public diagnostics: Diagnostic[] = [];

  constructor(private tokens: Token[], private lines: string[]) {}

  /** `diagram: sequence` as the first statement (comments and blank lines may come before it). */
  private readSequenceDirective(): boolean {
    let n = 0;
    while (this.tokens[n] && (this.tokens[n]!.kind === 'NEWLINE' || this.tokens[n]!.kind === 'COMMENT')) n++;
    const [a, b, c] = [this.tokens[n], this.tokens[n + 1], this.tokens[n + 2]];
    if (a?.kind === 'IDENT' && a.value === 'diagram' && b?.kind === 'COLON' && c?.kind === 'IDENT' && c.value === 'sequence') {
      this.idx = n + 3;
      return true;
    }
    return false;
  }

  private peek(offset = 0): Token {
    return this.tokens[this.idx + offset] ?? this.tokens[this.tokens.length - 1]!;
  }

  private consume(): Token {
    const t = this.tokens[this.idx]!;
    this.idx++;
    return t;
  }

  private match(...kinds: Token['kind'][]): boolean {
    return kinds.includes(this.peek().kind);
  }

  private skipNewlines(): void {
    while (this.peek().kind === 'NEWLINE') this.idx++;
  }

  /** Find the next non-NEWLINE token after the current head without advancing. */
  private peekSignificant(skip = 0): Token {
    let n = this.idx + skip;
    while (this.tokens[n] && this.tokens[n]!.kind === 'NEWLINE') n++;
    return this.tokens[n] ?? this.tokens[this.tokens.length - 1]!;
  }

  parse(): Program {
    const statements: Statement[] = [];
    const directive = this.readSequenceDirective();
    this.sequence = directive;

    while (this.peek().kind !== 'EOF') {
      const t = this.peek();
      if (t.kind === 'NEWLINE') {
        this.idx++;
        continue;
      }
      if (t.kind === 'COMMENT') {
        statements.push({
          type: 'comment',
          text: t.value,
          span: spanOf(t),
        });
        this.idx++;
        continue;
      }
      if (t.kind === 'RBRACE') {
        // Stray closing brace at top level
        this.diagnostics.push({
          message: 'Unexpected }',
          line: t.line,
          column: t.col,
          length: t.length,
          severity: 'error',
        });
        this.idx++;
        continue;
      }

      try {
        const stmt = this.parseStatement();
        if (stmt) statements.push(stmt);
      } catch (err) {
        if (err instanceof ParseError) {
          this.diagnostics.push(err.diagnostic);
          this.recoverToNextStatement();
        } else {
          throw err;
        }
      }
    }

    return directive ? { statements, kind: 'sequence' } : { statements };
  }

  private recoverToNextStatement(): void {
    while (this.peek().kind !== 'NEWLINE' && this.peek().kind !== 'EOF') {
      this.idx++;
    }
  }

  private parseStatement(): Statement | null {
    const first = this.peek();
    if (first.kind !== 'IDENT') {
      throw new ParseError({
        message: `Expected a name here, got "${first.value || describeToken(first.kind)}"`,
        line: first.line,
        column: first.col,
        length: first.length,
        severity: 'error',
      });
    }

    // Look ahead past the identifier to determine declaration vs edge.
    let j = this.idx + 1;
    while (this.tokens[j] && this.tokens[j]!.kind === 'NEWLINE') j++;
    const next = this.tokens[j];

    if (next && (next.kind === 'ARROW_FWD' || next.kind === 'ARROW_BWD' ||
                 next.kind === 'ARROW_BI' || next.kind === 'EDGE_DASH' ||
                 next.kind === 'EDGE_FAT')) {
      return this.parseEdge();
    }

    if (this.sequence) {
      const special = this.parseSequenceLine(first, this.tokens[this.idx + 1]);
      if (special) return special;
    }

    // Otherwise it's a node or group declaration.
    return this.parseDeclaration();
  }

  /**
   * Notes, frames and `else`/`end` lines of a sequence diagram. Each is a whole line: the keyword is the start of the
   * identifier token, and the rest of that token is its text. A line that opens a property list or a group is a
   * declaration, so a participant named `Loop` still declares one.
   */
  private parseSequenceLine(first: Token, after: Token | undefined): NoteDecl | FrameDecl | FrameElseDecl | FrameEndDecl | null {
    const value = first.value.trim();
    // The documented form of a condition used to be read as a node named `alt` or `loop`, and the frame was lost.
    const bracketed = after?.kind === 'LBRACKET' ? BRACKETED_FRAME.exec((this.lines[first.line - 1] ?? '').slice(first.col - 1)) : null;
    if (bracketed) {
      while (!['NEWLINE', 'EOF', 'COMMENT'].includes(this.peek().kind)) this.consume();
      const keyword = bracketed[1]!.toLowerCase();
      const label = bracketed[2]!.trim();
      return keyword === 'else' ? { type: 'else', label, span: spanOf(first) } : { type: 'frame', keyword, label, span: spanOf(first) };
    }
    const endsLine = !after || after.kind === 'NEWLINE' || after.kind === 'EOF' || after.kind === 'COLON' || after.kind === 'COMMA';
    if (!endsLine) return null;
    const span = spanOf(first);

    const note = NOTE_LINE.exec(value);
    if (note) {
      this.consume();
      const keyword = note[1]!.toLowerCase().replace(/\s+/g, ' ');
      const side = keyword === 'left of' ? 'left' : keyword === 'right of' ? 'right' : 'over';
      const over = [note[2]!.trim()];
      const overSpans: SrcSpan[] = [span];
      while (this.peek().kind === 'COMMA') {
        this.consume();
        const name = this.peek();
        if (name.kind !== 'IDENT') break;
        this.consume();
        over.push(name.value.trim());
        overSpans.push(spanOf(name));
      }
      let text: string | null = null;
      if (this.peek().kind === 'COLON') {
        this.consume();
        text = this.parseLabel();
      }
      return { type: 'note', side, over, overSpans, text, span };
    }

    if (value.toLowerCase() === 'end') {
      this.consume();
      return { type: 'end', span };
    }

    const else_ = ELSE_LINE.exec(value);
    if (else_) {
      this.consume();
      let label = (else_[1] ?? '').trim();
      if (this.peek().kind === 'COLON') {
        this.consume();
        label = this.parseLabel() ?? '';
      }
      return { type: 'else', label, span };
    }

    const frame = FRAME_LINE.exec(value);
    if (frame) {
      this.consume();
      let label = (frame[2] ?? '').trim();
      if (this.peek().kind === 'COLON') {
        this.consume();
        label = this.parseLabel() ?? '';
      }
      return { type: 'frame', keyword: frame[1]!.toLowerCase(), label, span };
    }

    return null;
  }

  private parseDeclaration(): NodeDecl | GroupDecl {
    const nameTok = this.consume();
    const name = nameTok.value;
    const nameSpan = spanOf(nameTok);

    let props: PropList | null = null;
    if (this.peek().kind === 'LBRACKET') {
      props = this.parsePropList();
    }

    // Optional: { ... } body makes it a group
    if (this.peek().kind === 'LBRACE') {
      const open = this.consume();
      if (this.depth >= MAX_GROUP_DEPTH) {
        this.skipBody();
        this.diagnostics.push({ message: `Groups are nested more than ${MAX_GROUP_DEPTH} deep; what is inside "${name}" was left out`, line: open.line, column: open.col, length: open.length, severity: 'error' });
        return { type: 'group', name, nameSpan, props, body: [] };
      }
      this.depth += 1;
      const body: Statement[] = [];
      while (this.peek().kind !== 'RBRACE' && this.peek().kind !== 'EOF') {
        const t = this.peek();
        if (t.kind === 'NEWLINE') {
          this.idx++;
          continue;
        }
        if (t.kind === 'COMMENT') {
          body.push({ type: 'comment', text: t.value, span: spanOf(t) });
          this.idx++;
          continue;
        }
        try {
          const stmt = this.parseStatement();
          if (stmt) body.push(stmt);
        } catch (err) {
          if (err instanceof ParseError) {
            this.diagnostics.push(err.diagnostic);
            this.recoverToNextStatement();
          } else throw err;
        }
      }
      this.depth -= 1;
      if (this.peek().kind === 'RBRACE') {
        this.consume();
      } else {
        this.diagnostics.push({
          message: 'Unclosed group (missing })',
          line: open.line,
          column: open.col,
          length: open.length,
          severity: 'error',
        });
      }
      return { type: 'group', name, nameSpan, props, body };
    }

    return { type: 'node', name, nameSpan, props };
  }

  private parseEdge(): EdgeDecl {
    const src = this.consume(); // IDENT
    const sourceSpan = spanOf(src);

    const opTok = this.consume();
    let op: EdgeDecl['op'];
    switch (opTok.kind) {
      case 'ARROW_FWD':
        op = '>';
        break;
      case 'ARROW_BWD':
        op = '<';
        break;
      case 'ARROW_BI':
        op = '<>';
        break;
      case 'EDGE_DASH':
        op = '--';
        break;
      case 'EDGE_FAT':
        op = '=>';
        break;
      default:
        throw new ParseError({
          message: `Expected edge operator, got "${opTok.value}"`,
          line: opTok.line,
          column: opTok.col,
          length: opTok.length,
          severity: 'error',
        });
    }

    if (this.peek().kind !== 'IDENT') {
      const t = this.peek();
      throw new ParseError({
        message: 'Expected target identifier after edge operator',
        line: t.line,
        column: t.col,
        length: t.length,
        severity: 'error',
      });
    }
    const tgt = this.consume();
    if (this.sequence && op === '<>') {
      this.diagnostics.push({
        message: 'A sequence message has one direction: use > (call), => (async), -- (reply) or < (call pointing left)',
        line: opTok.line,
        column: opTok.col,
        length: opTok.length,
        severity: 'warning',
      });
    }

    let label: string | null = null;
    if (this.peek().kind === 'COLON') {
      this.consume();
      label = this.parseLabel();
    }

    let props: PropList | null = null;
    if (this.peek().kind === 'LBRACKET') {
      props = this.parsePropList();
    }

    return {
      type: 'edge',
      source: src.value,
      target: tgt.value,
      sourceSpan,
      targetSpan: spanOf(tgt),
      op,
      opSpan: spanOf(opTok),
      label,
      props,
    };
  }

  /** Moves past a group's body, whatever is nested in it. */
  private skipBody(): void {
    let open = 1;
    while (open > 0 && this.peek().kind !== 'EOF') {
      const kind = this.consume().kind;
      if (kind === 'LBRACE') open += 1;
      else if (kind === 'RBRACE') open -= 1;
    }
  }

  /** The rest of the line as written, up to a property list, a closing brace or a comment. Commas, colons and arrows are part of it. */
  private parseLabel(): string | null {
    const first = this.peek();
    let last: Token | null = null;
    while (!this.match('NEWLINE', 'EOF', 'LBRACKET', 'LBRACE', 'RBRACE', 'COMMENT')) last = this.consume();
    if (!last) return null;
    if (last === first && first.quoted) return first.value;
    return (this.lines[first.line - 1] ?? '').slice(first.col - 1, last.col - 1 + last.length);
  }

  /**
   * Whether the list opened here is closed before something that cannot be inside one: another `[`, a brace, or an arrow
   * on a later line. A missing `]` used to swallow the statements after it, to the end of the file.
   */
  private listIsClosed(open: Token): boolean {
    for (let n = this.idx; n < this.tokens.length; n += 1) {
      const t = this.tokens[n]!;
      if (t.kind === 'RBRACKET') return true;
      if (t.kind === 'EOF' || t.kind === 'LBRACKET' || t.kind === 'LBRACE' || t.kind === 'RBRACE') return false;
      if (t.line > open.line && ['ARROW_FWD', 'ARROW_BWD', 'ARROW_BI', 'EDGE_DASH', 'EDGE_FAT'].includes(t.kind)) return false;
    }
    return false;
  }

  private parsePropList(): PropList {
    const open = this.consume(); // [
    const entries: PropList['entries'] = [];
    // Left open, the list ends with its own line, and the lines after it are read as usual.
    const closed = this.listIsClosed(open);
    const ended = () => this.match('RBRACKET', 'EOF') || (!closed && this.match('NEWLINE', 'LBRACE', 'RBRACE', 'LBRACKET'));

    while (!ended()) {
      if (this.peek().kind === 'NEWLINE' || this.peek().kind === 'COMMA') {
        this.idx++;
        continue;
      }
      if (this.peek().kind === 'COMMENT') {
        this.idx++;
        continue;
      }

      if (this.peek().kind !== 'IDENT') {
        const t = this.peek();
        this.diagnostics.push({
          message: `Expected a property name here, got "${t.value || describeToken(t.kind)}"`,
          line: t.line,
          column: t.col,
          length: t.length,
          severity: 'error',
        });
        this.idx++;
        continue;
      }
      const keyTok = this.consume();
      const key = keyTok.value.trim();

      if (this.peek().kind !== 'COLON') {
        // Treat as boolean flag
        entries.push({
          key,
          value: true,
          span: spanOf(keyTok),
        });
        continue;
      }
      this.consume(); // :

      if (this.peek().kind !== 'IDENT') {
        const t = this.peek();
        this.diagnostics.push({
          message: `Expected value for "${key}"`,
          line: t.line,
          column: t.col,
          length: t.length,
          severity: 'error',
        });
        continue;
      }
      const valTok = this.consume();
      entries.push({
        key,
        value: valTok.quoted ? valTok.value : parseValue(valTok.value),
        span: { line: keyTok.line, col: keyTok.col, length: valTok.col + valTok.length - keyTok.col },
      });
    }

    let closeSpan: SrcSpan;
    if (this.peek().kind === 'RBRACKET') {
      const c = this.consume();
      closeSpan = spanOf(c);
    } else {
      this.diagnostics.push({
        message: 'Unclosed property list (missing ]); it was ended at the end of this line',
        line: open.line,
        column: open.col,
        length: open.length,
        severity: 'error',
      });
      closeSpan = spanOf(open);
    }

    return {
      span: { line: open.line, col: open.col, length: closeSpan.col + closeSpan.length - open.col },
      entries,
    };
  }
}

function parseValue(raw: string): PropValue {
  const s = raw.trim();
  if (s === 'true') return true;
  if (s === 'false') return false;
  const n = Number(s);
  // Only a number that prints as it was written: a label of 1.50 or 007 is text, not 1.5 or 7.
  if (s && String(n) === s && Number.isFinite(n)) return n;
  return s;
}

/** The words for a token with no text of its own, so a message never shows an internal name such as RBRACKET. */
function describeToken(kind: string): string {
  const words: Record<string, string> = {
    LBRACKET: '[', RBRACKET: ']', LBRACE: '{', RBRACE: '}', COMMA: ',', COLON: ':', NEWLINE: 'end of line', EOF: 'end of file',
  };
  return words[kind] ?? 'a symbol';
}

export function parse(source: string): { program: Program; diagnostics: Diagnostic[] } {
  const tokens = lex(source);
  const parser = new Parser(tokens, sourceLines(source));
  const program = parser.parse();
  for (const t of tokens) {
    if (t.unclosedQuote)
      parser.diagnostics.push({ message: `Unclosed quote on line ${t.line}: the name runs to the end of the line`, line: t.line, column: t.col, length: t.length, severity: 'warning' });
  }
  return { program, diagnostics: parser.diagnostics };
}
