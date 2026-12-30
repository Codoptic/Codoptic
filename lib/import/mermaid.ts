/**
 * Mermaid to Codoptic DSL, for `flowchart` / `graph` and `sequenceDiagram`.
 *
 * Pipeline: split the source into lines and statements, scan each statement into tokens (identifiers, shapes, edge
 * operators, `&`, `:::class`), parse the token chain (`A --> B & C --> D`), then build a model (nodes, subgraphs, edges)
 * and emit DSL text. Anything that cannot be carried over is reported with its line in `issues`; nothing is dropped
 * without a note. The output is plain DSL and is checked by the app's own compiler in `openDiagram`.
 */

export type MermaidIssueKind = 'unsupported' | 'approximated';

export interface MermaidIssue {
  /** 1-based line in the Mermaid source. */
  line: number;
  kind: MermaidIssueKind;
  message: string;
  /** True when words of the source were left out of the diagram, not only styling. */
  dropped?: boolean;
}

export interface MermaidResult {
  dsl: string;
  diagramKind: 'flowchart' | 'sequence';
  issues: MermaidIssue[];
}

/** The source cannot be imported at all (empty, unknown diagram type, nothing to draw). */
export class MermaidImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MermaidImportError';
  }
}

type EdgeStyle = 'solid' | 'dashed' | 'thick';

// ---------------------------------------------------------------------------
// DSL output helpers
// ---------------------------------------------------------------------------

/** A quoted DSL string. Mirrors the lexer: `\"`, `\\` and `\n` are the only escapes. */
export function dslQuote(value: string): string {
  const escaped = value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, '\\n');
  return `"${escaped}"`;
}

const PLAIN_NAME = /^[\p{L}\p{N}_](?:[\p{L}\p{N}_ .()/-]*[\p{L}\p{N}_.)])?$/u;

/** A name as the DSL writes it: bare when that reads back unchanged, otherwise quoted. */
export function dslName(name: string): string {
  return PLAIN_NAME.test(name) && !name.includes('--') && !name.includes('//') ? name : dslQuote(name);
}

// ---------------------------------------------------------------------------
// Text helpers
// ---------------------------------------------------------------------------

/** Label text as Mermaid writes it: optional quotes, `<br>` as a line break, `#quot;` as a quote. */
export function labelText(raw: string): string {
  let s = raw.trim();
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) s = s.slice(1, -1);
  return s
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/#quot;/g, '"')
    .replace(/#35;/g, '#')
    .trim();
}

function unquote(raw: string): string {
  const s = raw.trim();
  return s.length >= 2 && s.startsWith('"') && s.endsWith('"') ? s.slice(1, -1) : s;
}

/** Index of the closing quote for the quote at `start`, or -1. */
function findQuoteEnd(text: string, start: number): number {
  for (let i = start + 1; i < text.length; i++) {
    if (text[i] === '"') return i;
  }
  return -1;
}

function lineOf(lineNo: number): string {
  return `Line ${lineNo}`;
}

function shortText(text: string): string {
  const t = text.trim();
  return t.length > 80 ? `${t.slice(0, 77)}...` : t;
}

/**
 * Splits one line on `;` that are outside quotes and brackets. Mermaid uses `;` as a statement separator.
 */
export function splitStatements(line: string): string[] {
  const parts: string[] = [];
  let current = '';
  let inQuote = false;
  let depth = 0;
  for (const ch of line) {
    if (ch === '"') inQuote = !inQuote;
    else if (!inQuote && '[({'.includes(ch)) depth += 1;
    else if (!inQuote && '])}'.includes(ch)) depth = Math.max(0, depth - 1);
    if (ch === ';' && !inQuote && depth === 0) {
      parts.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  parts.push(current);
  return parts;
}

// ---------------------------------------------------------------------------
// Flowchart tokenizer
// ---------------------------------------------------------------------------

interface RefTok {
  k: 'ref';
  id: string;
  quoted: boolean;
}
interface ShapeTok {
  k: 'shape';
  shape: string;
  text: string;
}
interface ClassTok {
  k: 'class';
  name: string;
}
interface AmpTok {
  k: 'amp';
}
interface EdgeTok {
  k: 'edge';
  bidir: boolean;
  arrow: boolean;
  style: EdgeStyle;
  label: string | null;
  oddHead: boolean;
}
type FlowTok = RefTok | ShapeTok | ClassTok | AmpTok | EdgeTok;

interface EdgeRule {
  re: RegExp;
  bidir?: boolean;
  arrow: boolean;
  style: EdgeStyle;
  labelled?: boolean;
  odd?: boolean;
}

/** Sticky patterns, most specific first. `labelled` rules take the text between the operator halves. */
const EDGE_RULES: EdgeRule[] = [
  { re: /<={2,}>/y, bidir: true, arrow: true, style: 'thick' },
  { re: /<-{2,}>/y, bidir: true, arrow: true, style: 'solid' },
  { re: /<-\.+->/y, bidir: true, arrow: true, style: 'dashed' },
  { re: /={2}[ \t]+(\S.*?\S|\S)[ \t]+={2,}>/y, arrow: true, style: 'thick', labelled: true },
  { re: /={2,}>/y, arrow: true, style: 'thick' },
  { re: /={3,}/y, arrow: false, style: 'thick' },
  { re: /-\.[ \t]+(\S.*?\S|\S)[ \t]+\.->/y, arrow: true, style: 'dashed', labelled: true },
  { re: /-\.[ \t]+(\S.*?\S|\S)[ \t]+\.-/y, arrow: false, style: 'dashed', labelled: true },
  { re: /-\.+->/y, arrow: true, style: 'dashed' },
  { re: /-\.+-/y, arrow: false, style: 'dashed' },
  { re: /-{2}[ \t]+(\S.*?\S|\S)[ \t]+-{2,}>/y, arrow: true, style: 'solid', labelled: true },
  { re: /-{2}[ \t]+(\S.*?\S|\S)[ \t]+-{3,}/y, arrow: false, style: 'solid', labelled: true },
  { re: /-{2,}>/y, arrow: true, style: 'solid' },
  { re: /-{2,}[ox]/y, arrow: true, style: 'solid', odd: true },
  { re: /-{3,}/y, arrow: false, style: 'solid' },
  { re: /-{2}/y, arrow: false, style: 'solid' },
];

interface ShapeRule {
  open: string;
  closers: string[];
  shape: string;
}

/** Longest openers first, so `((` is not read as `(`. */
const SHAPE_RULES: ShapeRule[] = [
  { open: '(((', closers: [')))'], shape: 'circle' },
  { open: '((', closers: ['))'], shape: 'circle' },
  { open: '([', closers: ['])'], shape: 'stadium' },
  { open: '[[', closers: [']]'], shape: 'subroutine' },
  { open: '[(', closers: [')]'], shape: 'cylinder' },
  { open: '{{', closers: ['}}'], shape: 'hexagon' },
  { open: '[/', closers: ['/]', '\\]'], shape: 'parallelogram' },
  { open: '[\\', closers: ['\\]', '/]'], shape: 'trapezoid' },
  { open: '(', closers: [')'], shape: 'rounded' },
  { open: '[', closers: [']'], shape: 'rect' },
  { open: '{', closers: ['}'], shape: 'rhombus' },
  { open: '>', closers: [']'], shape: 'asymmetric' },
];

const SHAPE_NAMES: Record<string, string> = {
  circle: 'circle',
  stadium: 'stadium',
  subroutine: 'subroutine',
  cylinder: 'cylinder',
  hexagon: 'hexagon',
  parallelogram: 'parallelogram',
  trapezoid: 'trapezoid',
  rounded: 'rounded',
  rhombus: 'diamond',
  asymmetric: 'flag',
};

const ID_RE = /^[\p{L}\p{N}_]+(?:[-.][\p{L}\p{N}_]+)*/u;
const CLASS_RE = /^:::([\p{L}\p{N}_-]+)/u;

function matchShape(text: string, at: number): { tok: ShapeTok; end: number } | null {
  for (const rule of SHAPE_RULES) {
    if (!text.startsWith(rule.open, at)) continue;
    let p = at + rule.open.length;
    if (text[p] === '"') {
      const close = findQuoteEnd(text, p);
      if (close < 0) throw new Error('an unclosed quoted label');
      const content = text.slice(p + 1, close);
      p = close + 1;
      while (text[p] === ' ' || text[p] === '\t') p++;
      const closer = rule.closers.find((c) => text.startsWith(c, p));
      if (!closer) throw new Error(`a shape that does not end with ${rule.closers[0]}`);
      return { tok: { k: 'shape', shape: rule.shape, text: content }, end: p + closer.length };
    }
    let best = -1;
    let bestLen = 0;
    for (const closer of rule.closers) {
      const idx = text.indexOf(closer, p);
      if (idx >= 0 && (best < 0 || idx < best)) {
        best = idx;
        bestLen = closer.length;
      }
    }
    if (best < 0) throw new Error(`a shape that does not end with ${rule.closers[0]}`);
    return { tok: { k: 'shape', shape: rule.shape, text: text.slice(p, best).trim() }, end: best + bestLen };
  }
  return null;
}

function matchEdge(text: string, at: number): { tok: EdgeTok; end: number } | null {
  for (const rule of EDGE_RULES) {
    rule.re.lastIndex = at;
    const m = rule.re.exec(text);
    if (!m || m.index !== at) continue;
    let end = at + m[0].length;
    let label: string | null = rule.labelled ? (m[1] ?? '').trim() || null : null;
    if (label === null) {
      let p = end;
      while (text[p] === ' ' || text[p] === '\t') p++;
      if (text[p] === '|') {
        const close = text.indexOf('|', p + 1);
        if (close < 0) throw new Error('an unclosed edge label');
        label = text.slice(p + 1, close).trim() || null;
        end = close + 1;
      }
    }
    return {
      tok: { k: 'edge', bidir: rule.bidir === true, arrow: rule.arrow, style: rule.style, label, oddHead: rule.odd === true },
      end,
    };
  }
  return null;
}

/** Scans one flowchart statement into tokens. Throws a short reason when the text cannot be read. */
export function scanFlow(text: string): FlowTok[] {
  const toks: FlowTok[] = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === ' ' || ch === '\t') {
      i++;
      continue;
    }
    if (ch === '&') {
      toks.push({ k: 'amp' });
      i++;
      continue;
    }
    if (ch === ':') {
      const m = CLASS_RE.exec(text.slice(i));
      if (!m) throw new Error(`"${text.slice(i, i + 12)}"`);
      toks.push({ k: 'class', name: m[1]! });
      i += m[0].length;
      continue;
    }
    if (ch === '"') {
      const close = findQuoteEnd(text, i);
      if (close < 0) throw new Error('an unclosed quoted name');
      toks.push({ k: 'ref', id: text.slice(i + 1, close), quoted: true });
      i = close + 1;
      continue;
    }
    const edge = matchEdge(text, i);
    if (edge) {
      toks.push(edge.tok);
      i = edge.end;
      continue;
    }
    const id = ID_RE.exec(text.slice(i));
    if (!id) throw new Error(`"${ch}"`);
    toks.push({ k: 'ref', id: id[0], quoted: false });
    i += id[0].length;
    let j = i;
    while (text[j] === ' ' || text[j] === '\t') j++;
    const shape = matchShape(text, j);
    if (shape) {
      toks.push(shape.tok);
      i = shape.end;
    }
  }
  return toks;
}

// ---------------------------------------------------------------------------
// Flowchart parser (token chain -> element groups and edges)
// ---------------------------------------------------------------------------

interface NodeRef {
  id: string;
  shape: ShapeTok | null;
  classes: string[];
}

function describe(t: FlowTok | undefined): string {
  if (!t) return 'the end of the line';
  if (t.k === 'ref') return t.id;
  if (t.k === 'edge') return t.arrow ? '-->' : '---';
  if (t.k === 'amp') return '&';
  if (t.k === 'class') return `:::${t.name}`;
  return `[${t.text}]`;
}

/**
 * `A --> B & C --> D`: `groups` holds the node lists between edges, `edges` the operators between them.
 */
export function parseFlowChain(toks: FlowTok[]): { groups: NodeRef[][]; edges: EdgeTok[] } {
  let p = 0;
  const groups: NodeRef[][] = [];
  const edges: EdgeTok[] = [];

  const readRef = (): NodeRef => {
    const t = toks[p];
    if (!t || t.k !== 'ref') throw new Error(`expected a node, found ${describe(t)}`);
    p++;
    const ref: NodeRef = { id: t.id, shape: null, classes: [] };
    for (;;) {
      const n = toks[p];
      if (n?.k === 'shape' && !ref.shape) {
        ref.shape = n;
        p++;
      } else if (n?.k === 'class') {
        ref.classes.push(n.name);
        p++;
      } else break;
    }
    return ref;
  };
  const readGroup = (): NodeRef[] => {
    const group = [readRef()];
    while (toks[p]?.k === 'amp') {
      p++;
      group.push(readRef());
    }
    return group;
  };

  groups.push(readGroup());
  while (p < toks.length) {
    const e = toks[p];
    if (e?.k !== 'edge') throw new Error(`expected an edge, found ${describe(e)}`);
    p++;
    edges.push(e);
    groups.push(readGroup());
  }
  return { groups, edges };
}

// ---------------------------------------------------------------------------
// Flowchart model
// ---------------------------------------------------------------------------

interface Scope {
  id: string | null;
  label: string | null;
  direction: 'DOWN' | 'RIGHT' | 'UP' | 'LEFT' | null;
  items: Array<{ kind: 'node'; id: string } | { kind: 'group'; scope: Scope }>;
}

interface FlowNode {
  id: string;
  label: string | null;
  shape: string;
  scope: Scope;
}

interface FlowEdge {
  from: string;
  to: string;
  op: '>' | '<>' | '=>' | '--';
  style: 'dashed' | 'thick' | null;
  label: string | null;
}

const DIRECTIONS: Record<string, Scope['direction']> = {
  TB: 'DOWN',
  TD: 'DOWN',
  BT: 'UP',
  LR: 'RIGHT',
  RL: 'LEFT',
};

const UNSUPPORTED_FLOW_KEYWORDS = new Set(['classDef', 'class', 'style', 'linkStyle', 'click', 'accTitle', 'accDescr', 'title']);

function mapEdge(e: EdgeTok): { op: FlowEdge['op']; style: FlowEdge['style'] } {
  if (e.bidir) return { op: '<>', style: e.style === 'solid' ? null : e.style };
  if (e.arrow) return e.style === 'thick' ? { op: '=>', style: null } : { op: '>', style: e.style === 'dashed' ? 'dashed' : null };
  return { op: '--', style: e.style === 'solid' ? null : e.style };
}

class FlowBuilder {
  readonly nodes = new Map<string, FlowNode>();
  readonly edges: FlowEdge[] = [];
  readonly root: Scope = { id: null, label: null, direction: null, items: [] };
  readonly groupsInOrder: Scope[] = [];
  readonly issues: MermaidIssue[] = [];
  private readonly stack: Scope[] = [this.root];
  private readonly groupIds = new Set<string>();
  private anonymous = 0;
  private topDirection: string | null = null;

  private get top(): Scope {
    return this.stack[this.stack.length - 1]!;
  }

  private issue(line: number, kind: MermaidIssueKind, message: string): void {
    this.issues.push({ line, kind, message });
  }

  setDirection(direction: string | null): void {
    this.topDirection = direction;
  }

  statement(text: string, line: number): void {
    const trimmed = text.trim();
    if (!trimmed) return;
    const word = /^[A-Za-z]+/.exec(trimmed)?.[0] ?? '';
    const after = trimmed.slice(word.length);
    if (word === 'subgraph' && (after === '' || /^\s/.test(after))) {
      this.openGroup(after.trim());
      return;
    }
    if (trimmed === 'end') {
      if (this.stack.length === 1) this.issue(line, 'unsupported', `${lineOf(line)}: "end" has no matching subgraph, so it was ignored.`);
      else this.stack.pop();
      return;
    }
    if (word === 'direction' && /^\s/.test(after)) {
      const dir = DIRECTIONS[after.trim().toUpperCase()];
      if (!dir) throw new Error(`an unknown direction "${after.trim()}"`);
      if (this.top === this.root) this.issue(line, 'approximated', `${lineOf(line)}: a direction at the top level is not kept; the editor lays out the diagram.`);
      else this.top.direction = dir;
      return;
    }
    if (UNSUPPORTED_FLOW_KEYWORDS.has(word) && (after === '' || /^\s/.test(after))) {
      this.issue(line, 'unsupported', `${lineOf(line)}: "${word}" styling or links are not imported, so this line was left out.`);
      return;
    }

    const { groups, edges } = parseFlowChain(scanFlow(trimmed));
    if (groups.some((group) => group.some((ref) => ref.classes.length > 0))) {
      this.issue(line, 'unsupported', `${lineOf(line)}: node classes (:::name) are not imported; the nodes were kept without them.`);
    }
    const lists = groups.map((group) => group.map((ref) => this.upsertRef(ref, line)));
    edges.forEach((edge, k) => {
      for (const from of lists[k]!) {
        for (const to of lists[k + 1]!) this.addEdge(edge, from, to, line);
      }
    });
  }

  /** Call once the source is read. Groups that were never closed are kept, with a note. */
  finish(): void {
    for (const scope of this.stack.slice(1)) {
      this.issue(0, 'approximated', `A subgraph "${scope.id ?? ''}" was not closed with "end"; its contents were kept inside it.`);
    }
    if (this.topDirection && this.topDirection !== 'TB' && this.topDirection !== 'TD') {
      this.issue(0, 'approximated', `The ${this.topDirection} layout direction is not kept; the editor lays out the diagram.`);
    }
  }

  private openGroup(rest: string): void {
    let id: string;
    let label: string | null = null;
    const m = /^(?:"([^"]*)"|([^\s[]+))\s*(?:\[(.*)\])?$/.exec(rest);
    if (rest === '') {
      this.anonymous += 1;
      id = `Subgraph ${this.anonymous}`;
    } else if (m) {
      id = (m[1] ?? m[2] ?? '').trim();
      label = m[3] !== undefined ? labelText(m[3]) : null;
    } else {
      id = rest;
    }
    if (!id) throw new Error('a subgraph without a name');
    if (label === id) label = null;
    const scope: Scope = { id, label, direction: null, items: [] };
    this.top.items.push({ kind: 'group', scope });
    this.groupsInOrder.push(scope);
    this.groupIds.add(id);
    this.stack.push(scope);
  }

  private upsertRef(ref: NodeRef, line: number): string {
    const id = ref.id;
    const label = ref.shape ? labelText(ref.shape.text) : null;
    const existing = this.nodes.get(id);
    if (!existing) {
      const shape = ref.shape?.shape ?? 'rect';
      if (shape !== 'rect') {
        this.issue(line, 'approximated', `${lineOf(line)}: node "${id}" has a ${SHAPE_NAMES[shape] ?? shape} shape, which is drawn as a box.`);
      }
      if (this.groupIds.has(id)) {
        this.issue(line, 'approximated', `${lineOf(line)}: "${id}" is also a subgraph name; the node is kept separate from the subgraph.`);
      }
      const node: FlowNode = { id, label: label && label !== id ? label : null, shape, scope: this.top };
      this.nodes.set(id, node);
      this.top.items.push({ kind: 'node', id });
    } else if (label !== null && label !== id && label !== existing.label) {
      if (existing.label !== null) {
        this.issue(line, 'approximated', `${lineOf(line)}: node "${id}" is given a new label; the later label is used.`);
      }
      existing.label = label;
    }
    return id;
  }

  private addEdge(edge: EdgeTok, from: string, to: string, line: number): void {
    if (edge.oddHead) {
      this.issue(line, 'approximated', `${lineOf(line)}: an arrow head "o" or "x" is drawn as a plain arrow.`);
    }
    const mapped = mapEdge(edge);
    const label = edge.label ? labelText(edge.label) : '';
    this.edges.push({ from, to, op: mapped.op, style: mapped.style, label: label || null });
  }
}

// ---------------------------------------------------------------------------
// Sequence diagram
// ---------------------------------------------------------------------------

const MESSAGE_RE = /^(.+?)\s*(-->>|->>|-->|->|--\)|-\)|--x|-x)\s*(.+?)\s*(?::\s*(.*))?$/;
const PARTICIPANT_RE = /^(participant|actor)\s+(.+?)(?:\s+as\s+(.+))?$/;

/** Lines with no equal in the native sequence form. They are left out with a warning; the messages around them are kept. */
const SEQUENCE_DROPPED = new Set(['autonumber', 'title', 'accTitle', 'accDescr', 'properties', 'details', 'config', 'link', 'links', 'create', 'destroy']);
/** Background or grouping boxes: the box is not drawn, the messages inside it are. */
const SEQUENCE_BOXES = new Set(['rect', 'box']);
/** Frames the native form draws, keyword as written. */
/** Branch lines that become `else` in the frame that owns them. */
const SEQUENCE_BRANCHES = new Set(['else', 'and', 'option']);
const SEQUENCE_NOTE = /^note\s+(over|left\s+of|right\s+of)\s+(.+?)(?:\s*:\s*(.*))?$/i;
const SEQUENCE_FRAME = /^(alt|opt|loop|par|critical|break)\b\s*(.*)$/i;
const SEQUENCE_BRANCH = /^(else|and|option)\b\s*(.*)$/i;

/** A frame condition as the native form reads it: no brackets or colons inside, which would end the condition early. */
function frameCondition(text: string): { text: string; changed: boolean } {
  const clean = text.trim().replace(/\[/g, '(').replace(/\]/g, ')').replace(/[{}]/g, ' ').replace(/:/g, ' -');
  return { text: clean, changed: clean !== text.trim() };
}

/**
 * A sequence diagram in the native form: participants in order, then each message, note and frame line as written.
 * Every message is kept, in order. A line the native form cannot hold is left out and reported.
 */
class SequenceBuilder {
  readonly participants = new Map<string, { label: string | null; actor: boolean }>();
  readonly order: string[] = [];
  /** The lines after the participants, in the order written. */
  readonly body: string[] = [];
  readonly issues: MermaidIssue[] = [];
  private readonly blocks: Array<'frame' | 'box'> = [];

  private issue(line: number, kind: MermaidIssueKind, message: string): void {
    this.issues.push({ line, kind, message });
  }

  private ensure(id: string, label: string | null = null, actor = false): void {
    const existing = this.participants.get(id);
    if (!existing) {
      this.participants.set(id, { label: label && label !== id ? label : null, actor });
      this.order.push(id);
      return;
    }
    if (label && label !== id && existing.label === null) existing.label = label;
    if (actor) existing.actor = true;
  }

  statement(text: string, line: number): void {
    const trimmed = text.trim();
    if (!trimmed) return;
    const word = /^[A-Za-z]+/.exec(trimmed)?.[0] ?? '';
    const rest = trimmed.slice(word.length);
    const keyword = word.length > 0 && (rest === '' || /^\s/.test(rest));

    if (keyword && SEQUENCE_DROPPED.has(word)) {
      this.issue(line, 'unsupported', `${lineOf(line)}: "${word}" has no equal in a Codoptic sequence diagram, so this line was left out.`);
      return;
    }
    if (keyword && (word === 'activate' || word === 'deactivate')) {
      this.issue(line, 'approximated', `${lineOf(line)}: "${word}" is not written; activation bars are drawn from the calls.`);
      return;
    }
    if (keyword && SEQUENCE_BOXES.has(word)) {
      this.blocks.push('box');
      this.issue(line, 'approximated', `${lineOf(line)}: "${word}" is not drawn; the messages inside it are kept.`);
      return;
    }
    if (keyword && word === 'end') {
      const open = this.blocks.pop();
      if (open === undefined) this.issue(line, 'unsupported', `${lineOf(line)}: "end" closes nothing, so this line was left out.`);
      else if (open === 'frame') this.body.push('end');
      return;
    }
    const frame = SEQUENCE_FRAME.exec(trimmed);
    if (frame) {
      const cond = frameCondition(frame[2] ?? '');
      if (cond.changed) this.issue(line, 'approximated', `${lineOf(line)}: brackets and colons in the condition are drawn as plain characters.`);
      this.blocks.push('frame');
      this.body.push(`${frame[1]!.toLowerCase()}${cond.text ? ` [${cond.text}]` : ''}`);
      return;
    }
    const branch = SEQUENCE_BRANCH.exec(trimmed);
    if (branch && SEQUENCE_BRANCHES.has(branch[1]!.toLowerCase())) {
      if (this.blocks.at(-1) !== 'frame') {
        this.issue(line, 'unsupported', `${lineOf(line)}: "${branch[1]}" is outside a frame, so this line was left out.`);
        return;
      }
      const cond = frameCondition(branch[2] ?? '');
      this.body.push(`else${cond.text ? ` [${cond.text}]` : ''}`);
      return;
    }
    const note = SEQUENCE_NOTE.exec(trimmed);
    if (note) {
      const side = note[1]!.toLowerCase().replace(/\s+/g, ' ');
      const names = (note[2] ?? '').split(',').map((name) => unquote(name.trim())).filter(Boolean);
      for (const name of names) this.ensure(name);
      const over = side === 'over' ? 'over' : side === 'left of' ? 'left of' : 'right of';
      const words = note[3] !== undefined ? labelText(note[3]) : '';
      this.body.push(`note ${over} ${names.map(dslName).join(', ')}${words ? `: ${words}` : ''}`);
      return;
    }
    const part = PARTICIPANT_RE.exec(trimmed);
    if (part) {
      this.ensure(unquote(part[2] ?? ''), part[3] ? labelText(part[3]) : null, part[1] === 'actor');
      return;
    }
    const msg = MESSAGE_RE.exec(trimmed);
    if (!msg) throw new Error('not a participant, note, frame or message');
    let to = unquote(msg[3] ?? '');
    if (to.startsWith('+') || to.startsWith('-')) {
      to = to.slice(1).trim();
      this.issue(line, 'approximated', `${lineOf(line)}: activation marks (+/-) are not written; the bars come from the calls, and the message was kept.`);
    }
    const from = unquote(msg[1] ?? '');
    const arrow = msg[2]!;
    const label = msg[4] !== undefined && msg[4].trim() !== '' ? labelText(msg[4]) : null;
    this.ensure(from);
    this.ensure(to);
    if (arrow === '-x') this.issue(line, 'approximated', `${lineOf(line)}: a cross arrow head is drawn as a plain arrow.`);
    if (arrow === '--x') this.issue(line, 'approximated', `${lineOf(line)}: a dashed cross arrow is drawn as a dashed reply.`);
    if (arrow === '--)') this.issue(line, 'approximated', `${lineOf(line)}: a dashed async arrow is drawn as a solid async arrow.`);
    // The native form has three kinds: a call (>), an async message (=>) and a reply (--, drawn from the right-hand name back to the left).
    if (arrow === '-->' || arrow === '-->>' || arrow === '--x') this.body.push(edgeLine(to, '--', from, label, null));
    else if (arrow === '-)' || arrow === '--)') this.body.push(edgeLine(from, '=>', to, label, null));
    else this.body.push(edgeLine(from, '>', to, label, null));
  }

  finish(): void {
    while (this.blocks.length) {
      const open = this.blocks.pop();
      if (open === 'frame') this.body.push('end');
    }
  }
}

// ---------------------------------------------------------------------------
// Emitters
// ---------------------------------------------------------------------------

function nodeLine(id: string, label: string | null, shape: string | null, pad: string): string {
  const props: string[] = [];
  if (label !== null) props.push(`label: ${dslQuote(label)}`);
  if (shape !== null) props.push(`shape: ${shape}`);
  return `${pad}${dslName(id)}${props.length ? ` [${props.join(', ')}]` : ''}`;
}

function emitFlow(b: FlowBuilder): string {
  const used = new Set<string>(b.nodes.keys());
  const groupNames = new Map<Scope, string>();
  for (const scope of b.groupsInOrder) {
    const base = scope.id ?? 'Subgraph';
    let name = base;
    let n = 2;
    while (used.has(name)) {
      name = n === 2 ? `${base} (group)` : `${base} (group ${n})`;
      n += 1;
    }
    used.add(name);
    groupNames.set(scope, name);
  }

  const out: string[] = ['// Imported from a Mermaid flowchart'];
  const emitItems = (scope: Scope, pad: string): void => {
    for (const item of scope.items) {
      if (item.kind === 'node') {
        const node = b.nodes.get(item.id)!;
        out.push(nodeLine(node.id, node.label, null, pad));
        continue;
      }
      const group = item.scope;
      const props: string[] = [];
      if (group.label !== null) props.push(`label: ${dslQuote(group.label)}`);
      if (group.direction) props.push(`direction: ${group.direction}`);
      const head = `${pad}${dslName(groupNames.get(group)!)}${props.length ? ` [${props.join(', ')}]` : ''} {`;
      out.push(head);
      emitItems(group, `${pad}  `);
      out.push(`${pad}}`);
    }
  };
  emitItems(b.root, '');
  for (const edge of b.edges) out.push(edgeLine(edge.from, edge.op, edge.to, edge.label, edge.style));
  return `${out.join('\n')}\n`;
}

function edgeLine(from: string, op: string, to: string, label: string | null, style: string | null): string {
  const labelPart = label !== null ? `: ${dslQuote(label)}` : '';
  const stylePart = style !== null ? ` [style: ${style}]` : '';
  return `${dslName(from)} ${op} ${dslName(to)}${labelPart}${stylePart}`;
}

function emitSequence(b: SequenceBuilder): string {
  const out: string[] = ['// Imported from a Mermaid sequence diagram', 'diagram: sequence'];
  for (const id of b.order) {
    const part = b.participants.get(id);
    out.push(nodeLine(id, part?.label ?? null, part?.actor ? 'actor' : 'participant', ''));
  }
  out.push(...b.body);
  return `${out.join('\n')}\n`;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

const FLOW_HEADER = /^(flowchart|graph)(?:\s+(TB|TD|BT|RL|LR))?$/i;
const SEQUENCE_HEADER = /^sequenceDiagram$/;
const BLOCK_DIAGRAMS = /^([A-Za-z][\w-]*)/;

/**
 * Limits on what the converter will read. The rules are regular expressions that run synchronously on the calling thread,
 * so on the server one very long input would hold up every other request, and a timer cannot interrupt them. A diagram
 * over these sizes gets a plain message instead of a long wait; a person can still open a smaller part of it.
 */
export const MERMAID_LIMITS = { chars: 60_000, lines: 3_000, nodes: 1_000, edges: 4_000 } as const;

/**
 * Converts Mermaid text (flowchart, graph or sequenceDiagram) to Codoptic DSL.
 * Throws MermaidImportError when the diagram type is not supported or there is nothing to draw.
 */
export function convertMermaid(source: string): MermaidResult {
  if (source.length > MERMAID_LIMITS.chars) {
    throw new MermaidImportError(`The Mermaid source is too large to draw (more than ${MERMAID_LIMITS.chars.toLocaleString('en-AU')} characters).`);
  }
  if (source.split('\n').length > MERMAID_LIMITS.lines) {
    throw new MermaidImportError(`The Mermaid source is too large to draw (more than ${MERMAID_LIMITS.lines.toLocaleString('en-AU')} lines).`);
  }
  const lines = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  const headerIssues: MermaidIssue[] = [];

  let headerIdx = -1;
  let header: { kind: 'flowchart'; direction: string | null } | { kind: 'sequence' } | null = null;
  let inFrontMatter = false;
  for (let idx = 0; idx < lines.length && header === null; idx++) {
    const t = lines[idx]!.trim();
    if (!t) continue;
    if (t === '---') {
      inFrontMatter = !inFrontMatter;
      continue;
    }
    if (inFrontMatter) {
      if (/^title:/i.test(t)) headerIssues.push({ line: idx + 1, kind: 'approximated', message: `${lineOf(idx + 1)}: the front matter title is not imported.` });
      continue;
    }
    if (t.startsWith('%%')) {
      if (t.startsWith('%%{')) headerIssues.push({ line: idx + 1, kind: 'approximated', message: `${lineOf(idx + 1)}: diagram configuration is ignored; the editor applies its own styling.` });
      continue;
    }
    const clean = t.replace(/;+$/, '').trim();
    const flow = FLOW_HEADER.exec(clean);
    if (flow) {
      header = { kind: 'flowchart', direction: flow[2]?.toUpperCase() ?? null };
      headerIdx = idx;
    } else if (SEQUENCE_HEADER.test(clean)) {
      header = { kind: 'sequence' };
      headerIdx = idx;
    } else {
      const word = BLOCK_DIAGRAMS.exec(clean)?.[1] ?? clean.slice(0, 20);
      throw new MermaidImportError(
        `The Mermaid diagram type "${word}" is not supported yet. You can import flowchart, graph and sequenceDiagram. To use this one, draw it in the editor, or redraw it as one of those and import that.`,
      );
    }
  }
  if (header === null) throw new MermaidImportError('No Mermaid diagram was found. The text is empty or has no diagram header.');

  const issues: MermaidIssue[] = [...headerIssues];
  const handle = (lineNo: number, text: string, run: (stmt: string) => void): void => {
    for (const stmt of splitStatements(text)) {
      if (!stmt.trim()) continue;
      try {
        run(stmt);
      } catch (err) {
        const reason = err instanceof Error ? err.message : 'an unknown reason';
        issues.push({
          line: lineNo,
          kind: 'unsupported',
          dropped: true,
          message: `${lineOf(lineNo)}: could not read "${shortText(stmt)}" (${reason}), so this line was left out.`,
        });
      }
    }
  };

  let body: string;
  if (header.kind === 'flowchart') {
    const flow = new FlowBuilder();
    flow.setDirection(header.direction);
    for (let idx = headerIdx + 1; idx < lines.length; idx++) {
      const raw = lines[idx]!;
      const t = raw.trim();
      if (!t || t.startsWith('%%')) {
        if (t.startsWith('%%{')) issues.push({ line: idx + 1, kind: 'approximated', message: `${lineOf(idx + 1)}: diagram configuration is ignored.` });
        continue;
      }
      handle(idx + 1, t, (stmt) => flow.statement(stmt, idx + 1));
    }
    flow.finish();
    issues.push(...flow.issues);
    if (flow.nodes.size === 0) throw new MermaidImportError('The Mermaid flowchart has no nodes to show.');
    if (flow.nodes.size > MERMAID_LIMITS.nodes) throw new MermaidImportError(`The diagram has too many nodes to draw (more than ${MERMAID_LIMITS.nodes.toLocaleString('en-AU')}).`);
    if (flow.edges.length > MERMAID_LIMITS.edges) throw new MermaidImportError(`The diagram has too many edges to draw (more than ${MERMAID_LIMITS.edges.toLocaleString('en-AU')}).`);
    body = emitFlow(flow);
  } else {
    const seq = new SequenceBuilder();
    for (let idx = headerIdx + 1; idx < lines.length; idx++) {
      const t = lines[idx]!.trim();
      if (!t || t.startsWith('%%')) continue;
      handle(idx + 1, t, (stmt) => seq.statement(stmt, idx + 1));
    }
    seq.finish();
    issues.push(...seq.issues);
    if (seq.order.length === 0) throw new MermaidImportError('The Mermaid sequence diagram has no participants or messages to show.');
    body = emitSequence(seq);
  }

  issues.sort((a, b) => a.line - b.line);
  return { dsl: body, diagramKind: header.kind, issues };
}
