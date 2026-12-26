/**
 * Changes one property of one declaration in the source, leaving the rest of the text alone. It works on the lexer's
 * tokens, so a comma or bracket inside a quoted value, a list over several lines and a comment are read as the parser reads them.
 */
import { formatDslText } from './formatter';
import { lex, sourceLines, type Token } from './lexer';

const EDGE_OPS = new Set<Token['kind']>(['ARROW_FWD', 'ARROW_BWD', 'ARROW_BI', 'EDGE_DASH', 'EDGE_FAT']);

/** The declaration's name token. The last one with the name, as that is the one edges attach to. */
function findDeclaration(tokens: Token[], name: string): number {
  let found = -1;
  let inList = false;
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i]!;
    if (t.kind === 'LBRACKET') inList = true;
    else if (t.kind === 'RBRACKET') inList = false;
    if (inList || t.kind !== 'IDENT' || t.value !== name) continue;
    const before = tokens[i - 1]?.kind;
    if (before && !['NEWLINE', 'LBRACE', 'RBRACE'].includes(before)) continue;
    let next = i + 1;
    while (tokens[next]?.kind === 'NEWLINE') next += 1;
    if (!EDGE_OPS.has(tokens[next]!.kind)) found = i;
  }
  return found;
}

/** An empty value takes the property out. */
export function rewriteDeclProp(dsl: string, name: string, key: string, value: string): string {
  const tokens = lex(dsl);
  const at = findDeclaration(tokens, name);
  if (at === -1) return dsl;
  const lines = sourceLines(dsl);
  // Join with the file's own line ending, so a Windows file keeps its CRLF after an edit.
  const eol = dsl.includes('\r\n') ? '\r\n' : '\n';
  const starts: number[] = [];
  let offset = 0;
  for (const line of lines) {
    starts.push(offset);
    offset += line.length + eol.length;
  }
  const source = lines.join(eol);
  const startOf = (t: Token) => starts[t.line - 1]! + t.col - 1;
  const endOf = (t: Token) => startOf(t) + t.length;
  const splice = (from: number, to: number, text: string) => source.slice(0, from) + text + source.slice(to);
  const prop = value === '' ? '' : `${key}: ${formatDslText(value)}`;

  const open = tokens[at + 1]!;
  if (open.kind !== 'LBRACKET') return prop ? splice(endOf(tokens[at]!), endOf(tokens[at]!), ` [${prop}]`) : dsl;

  let close = at + 2;
  while (!['RBRACKET', 'LBRACKET', 'LBRACE', 'RBRACE', 'EOF'].includes(tokens[close]!.kind)) close += 1;
  if (tokens[close]!.kind !== 'RBRACKET') return dsl;
  const inside = tokens.slice(at + 2, close);

  // Each property is the tokens between two commas or line ends.
  const props: Token[][] = [];
  let current: Token[] = [];
  for (const t of [...inside, { kind: 'COMMA' } as Token]) {
    if (t.kind === 'COMMA' || t.kind === 'NEWLINE' || t.kind === 'COMMENT') {
      if (current.length) props.push(current);
      current = [];
    } else current.push(t);
  }
  const index = props.findLastIndex((tokensOf) => tokensOf[0]!.value === key);
  if (index === -1) {
    if (!prop) return dsl;
    const last = props.at(-1)?.at(-1);
    return last ? splice(endOf(last), endOf(last), `, ${prop}`) : splice(endOf(open), startOf(tokens[close]!), prop);
  }
  const target = props[index]!;
  if (prop) return splice(startOf(target[0]!), endOf(target.at(-1)!), prop);
  if (props.length === 1) {
    const only = inside.every((t) => target.includes(t) || t.kind === 'COMMA' || t.kind === 'NEWLINE');
    return only ? splice(endOf(tokens[at]!), endOf(tokens[close]!), '') : splice(startOf(target[0]!), endOf(target.at(-1)!), '');
  }
  return index > 0 ? splice(endOf(props[index - 1]!.at(-1)!), endOf(target.at(-1)!), '') : splice(startOf(target[0]!), startOf(props[1]![0]!), '');
}
