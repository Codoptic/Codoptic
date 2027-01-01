/**
 * Applies a list of operations to a design, all or nothing. Pure: the input is never changed, and everything a change did not
 * touch is shared with the input. Each applied operation comes with the operations that take it back, so Undo is exact.
 *
 * Locks: a locked element cannot be moved, replaced or removed, and a locked board cannot move, resize or be removed. Its
 * words and colours can still change. Undo runs with `undo: true`, which skips the lock check, because a lock set since the
 * change is a change to the same element, and the caller refuses the undo as stale before it gets here.
 */
import { ATTR_NAME_RE, attrProblem, CSS_NAME_RE, CSS_PROPS, cssValueProblem, ID_RE, TAG_SET } from './allow';
import type { Board, BoardKind, CanvasNote, Comment, Design, DesignElement, DesignNode, DesignOp, Place, Token, Tweak } from './types';

export const LIMITS = {
  /** Boards on one design. */
  boards: 200,
  /** Elements in one board, counting its root. */
  elementsPerBoard: 2000,
  /** Elements in one design, boards and components together. */
  elements: 20000,
  /** Nesting depth of elements. */
  depth: 40,
  /** Operations in one change. Selecting every element of a 2,000-element board and nudging it sends one operation for each. */
  opsPerChange: 2000,
  /** Characters of text in one element. */
  textChars: 20000,
} as const;

export type OpFailureWhy = 'gone' | 'locked' | 'invalid';
export interface OpFailure {
  ok: false;
  why: OpFailureWhy;
  /** One plain sentence a person can read, naming what failed. */
  detail: string;
}
export interface OpSuccess {
  ok: true;
  design: Design;
  /** The operations as they were applied: fresh ids filled in, positions resolved. Replaying them gives the same design. */
  applied: DesignOp[];
  /** The operations that take the change back, in the order to run them. */
  undo: DesignOp[];
  /** Every element, board and other item the change read or changed, including what sat under anything it removed or moved. */
  touched: string[];
}
export type OpOutcome = OpSuccess | OpFailure;

class OpError extends Error {
  constructor(
    readonly why: OpFailureWhy,
    message: string,
  ) {
    super(message);
  }
}
const gone = (message: string) => new OpError('gone', message);
const locked = (message: string) => new OpError('locked', message);
const invalid = (message: string) => new OpError('invalid', message);

const KINDS: ReadonlySet<string> = new Set<BoardKind>(['screen', 'slide', 'document', 'poster', 'social', 'free']);
const AUTHORS: ReadonlySet<string> = new Set(['person', 'agent']);
const NOTE_KINDS: ReadonlySet<string> = new Set(['sticky', 'title', 'section', 'arrow', 'pen', 'image']);
const COLOURS: ReadonlySet<string> = new Set(['grey', 'red', 'orange', 'green', 'teal', 'blue', 'purple', 'pink', 'yellow']);
const TOKEN_KINDS: ReadonlySet<string> = new Set(['colour', 'space', 'radius', 'font', 'size', 'shadow', 'other']);
const TWEAK_CONTROLS: ReadonlySet<string> = new Set(['colour', 'range', 'choice', 'switch']);
const TOKEN_NAME_RE = /^[a-z][a-z0-9-]{0,60}$/;
const FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/;
const BOARD_KEYS: ReadonlySet<string> = new Set(['name', 'page', 'kind', 'x', 'y', 'w', 'h', 'fluid', 'locked', 'notes', 'guides']);
const BOARD_GEOMETRY: ReadonlySet<string> = new Set(['x', 'y', 'w', 'h', 'page', 'kind', 'fluid']);
const PROPS_KEYS: ReadonlySet<string> = new Set(['name', 'locked', 'hidden', 'interactions', 'when', 'slot']);

type Obj = Record<string, unknown>;
const isObj = (value: unknown): value is Obj => typeof value === 'object' && value !== null && !Array.isArray(value);
const isEl = (node: DesignNode): node is DesignElement => 'tag' in node;
const isText = (node: DesignNode): node is { text: string } => !('tag' in node);
const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);
const finite = (value: unknown, low: number, high: number): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= low && value <= high;

function need(condition: unknown, message: string): asserts condition {
  if (!condition) throw invalid(message);
}

function indexOf(value: unknown, length: number, what: string): number | undefined {
  if (value === undefined) return undefined;
  need(Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 1_000_000, `${what} must be a position from 0.`);
  return clamp(value as number, 0, length);
}

/** Every id in an element tree, the element's own included. */
function collectIds(el: DesignElement, into: Set<string>): void {
  into.add(el.id);
  for (const child of el.children) if (isEl(child)) collectIds(child, into);
}

function removeIds(el: DesignElement, from: Set<string>): void {
  from.delete(el.id);
  for (const child of el.children) if (isEl(child)) removeIds(child, from);
}

function treeIds(el: DesignElement): string[] {
  const out: string[] = [];
  const walk = (node: DesignElement) => {
    out.push(node.id);
    for (const child of node.children) if (isEl(child)) walk(child);
  };
  walk(el);
  return out;
}

function countElements(el: DesignElement): number {
  let n = 1;
  for (const child of el.children) if (isEl(child)) n += countElements(child);
  return n;
}

function depthOf(el: DesignElement): number {
  let deepest = 0;
  for (const child of el.children) if (isEl(child)) deepest = Math.max(deepest, depthOf(child));
  return deepest + 1;
}

/** A fresh id from a base, deterministic so the same change gives the same ids. */
function uniqueId(base: string, taken: Set<string>): string {
  const stem = base.slice(0, 50);
  for (let n = 2; ; n++) {
    const candidate = `${stem}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** The element with fresh ids wherever one collides with an id already taken or earlier in the same tree. Records the ids it keeps. */
function freshen(el: DesignElement, taken: Set<string>): DesignElement {
  const id = taken.has(el.id) ? uniqueId(el.id, taken) : el.id;
  taken.add(id);
  const children = el.children.map((child) => (isEl(child) ? freshen(child, taken) : child));
  return { ...el, id, children };
}

/** Checks the shape of an element and its descendants, and the words and styles they carry. Throws a plain reason. */
function checkElement(value: unknown, depth = 1): DesignElement {
  need(isObj(value), 'An element must be an object.');
  const el = value as unknown as DesignElement;
  need(typeof el.tag === 'string' && TAG_SET.has(el.tag), `The tag "${String(el.tag)}" is not allowed.`);
  need(typeof el.id === 'string' && ID_RE.test(el.id), `The element id "${String(el.id)}" is not valid. Use letters, digits, - and _ up to 64 characters.`);
  need(depth <= LIMITS.depth, `Elements may nest at most ${LIMITS.depth} levels deep.`);
  need(isObj(el.style), `The element "${el.id}" needs a style object.`);
  for (const [prop, val] of Object.entries(el.style)) {
    need(CSS_NAME_RE.test(prop) && CSS_PROPS.has(prop), `The style "${prop}" is not allowed.${/[A-Z]/.test(prop) ? ` Write it as the CSS name with dashes, such as ${prop.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}.` : ''}`);
    need(typeof val === 'string', `The style "${prop}" must be text.`);
    const problem = cssValueProblem(val as string, prop);
    need(!problem, `The style "${prop}": ${problem}`);
  }
  if (el.attrs !== undefined) {
    need(isObj(el.attrs), `The attributes of "${el.id}" must be an object.`);
    for (const [name, val] of Object.entries(el.attrs)) {
      need(ATTR_NAME_RE.test(name), `The attribute name "${name}" is not valid.`);
      need(typeof val === 'string', `The attribute "${name}" must be text.`);
      const problem = attrProblem(name, val as string);
      need(!problem, problem ?? '');
    }
  }
  need(Array.isArray(el.children), `The children of "${el.id}" must be a list.`);
  for (const child of el.children) {
    if (isText(child)) {
      need(typeof child.text === 'string' && child.text.length <= LIMITS.textChars, `Text in "${el.id}" is too long.`);
    } else {
      checkElement(child, depth + 1);
    }
  }
  if (el.locked !== undefined) need(typeof el.locked === 'boolean', 'locked must be true or false.');
  if (el.hidden !== undefined) need(typeof el.hidden === 'boolean', 'hidden must be true or false.');
  if (el.name !== undefined) need(typeof el.name === 'string' && el.name.length <= 80, 'A name must be text of up to 80 characters.');
  if (el.slot !== undefined) need(typeof el.slot === 'string' && el.slot.length <= 200, 'A slot must be text of up to 200 characters.');
  if (el.interactions !== undefined) need(Array.isArray(el.interactions), 'Interactions must be a list.');
  if (el.when !== undefined) need(isObj(el.when) && typeof el.when.state === 'string' && typeof el.when.is === 'string', 'When must name a state and a value.');
  return el;
}

function checkBoardFields(set: Obj, design: Design): void {
  for (const [key, val] of Object.entries(set)) {
    need(BOARD_KEYS.has(key), `A board cannot set "${key}".`);
    if (key === 'name') need(typeof val === 'string' && val.length <= 120, 'A board name is text of up to 120 characters.');
    if (key === 'page') need(typeof val === 'string' && design.pages.some((p) => p.id === val), `There is no page "${String(val)}".`);
    if (key === 'kind') need(typeof val === 'string' && KINDS.has(val), 'That board kind is not allowed.');
    if (key === 'x' || key === 'y') need(finite(val, -1_000_000, 1_000_000), `The board ${key} must be a number.`);
    if (key === 'w' || key === 'h') need(finite(val, 1, 20_000), `The board ${key} must be between 1 and 20,000.`);
    if (key === 'fluid' || key === 'locked') need(typeof val === 'boolean', `${key} must be true or false.`);
    if (key === 'notes') need(typeof val === 'string' && val.length <= 20_000, 'Notes are text of up to 20,000 characters.');
    if (key === 'guides') need(Array.isArray(val) && val.every((g) => isObj(g) && typeof g.kind === 'string'), 'Guides must be a list of guides.');
  }
}

function checkNote(value: unknown, design: Design): CanvasNote {
  need(isObj(value), 'A note must be an object.');
  const note = value as unknown as CanvasNote;
  need(typeof note.id === 'string' && ID_RE.test(note.id), 'A note needs an id of letters, digits, - and _.');
  need(typeof note.page === 'string' && design.pages.some((p) => p.id === note.page), `There is no page "${String(note.page)}".`);
  need(typeof note.kind === 'string' && NOTE_KINDS.has(note.kind), 'That note kind is not allowed.');
  need(finite(note.x, -1e6, 1e6) && finite(note.y, -1e6, 1e6), 'A note needs a position.');
  need(finite(note.w, 0, 20_000) && finite(note.h, 0, 20_000), 'A note needs a size.');
  if (note.text !== undefined) need(typeof note.text === 'string' && note.text.length <= 5000, 'Note text is up to 5,000 characters.');
  if (note.colour !== undefined) need(typeof note.colour === 'string' && COLOURS.has(note.colour), 'That note colour is not allowed.');
  if (note.points !== undefined) need(Array.isArray(note.points) && note.points.length <= 2000 && note.points.every((p) => Array.isArray(p) && p.length === 2 && p.every((n) => finite(n, -1e6, 1e6))), 'Note points must be pairs of numbers.');
  if (note.asset !== undefined) need(typeof note.asset === 'string' && ID_RE.test(note.asset), 'A note asset id is not valid.');
  return note;
}

function checkToken(value: unknown): Token {
  need(isObj(value), 'A token must be an object.');
  const token = value as unknown as Token;
  need(typeof token.name === 'string' && TOKEN_NAME_RE.test(token.name), `The token name "${String(token.name)}" is not valid. Use lower-case letters, digits and dashes.`);
  need(typeof token.value === 'string' && token.value.length > 0, 'A token needs a value.');
  const problem = cssValueProblem(token.value);
  need(!problem, `The token value: ${problem}`);
  need(typeof token.kind === 'string' && TOKEN_KINDS.has(token.kind), 'That token kind is not allowed.');
  if (token.label !== undefined) need(typeof token.label === 'string' && token.label.length <= 80, 'A token label is up to 80 characters.');
  return token;
}

function checkTweak(value: unknown): Tweak {
  need(isObj(value), 'A tweak must be an object.');
  const tweak = value as unknown as Tweak;
  need(typeof tweak.id === 'string' && ID_RE.test(tweak.id), 'A tweak needs an id of letters, digits, - and _.');
  need(typeof tweak.label === 'string' && tweak.label.length <= 80, 'A tweak label is up to 80 characters.');
  need(typeof tweak.control === 'string' && TWEAK_CONTROLS.has(tweak.control), 'That tweak control is not allowed.');
  if (tweak.control === 'switch') need(typeof (tweak as { state?: unknown }).state === 'string', 'A switch needs the state it sets.');
  else need(typeof (tweak as { token?: unknown }).token === 'string' && TOKEN_NAME_RE.test((tweak as { token: string }).token), 'A tweak needs a token name.');
  return tweak;
}

function checkComment(value: unknown, design: Design): Comment {
  need(isObj(value), 'A comment must be an object.');
  const c = value as unknown as Comment;
  need(typeof c.id === 'string' && ID_RE.test(c.id), 'A comment needs an id of letters, digits, - and _.');
  need(typeof c.board === 'string' && design.boards.some((b) => b.id === c.board), `There is no board "${String(c.board)}".`);
  need(Array.isArray(c.at) && c.at.length === 2 && c.at.every((n) => finite(n, 0, 1)), 'A comment position is two numbers from 0 to 1.');
  need(typeof c.text === 'string' && c.text.length <= 2000, 'A comment is up to 2,000 characters.');
  need(typeof c.by === 'string' && AUTHORS.has(c.by), 'A comment must name its author.');
  need(finite(c.createdAt, 0, Number.MAX_SAFE_INTEGER), 'A comment needs a time.');
  need(Array.isArray(c.replies), 'Replies must be a list.');
  if (c.element !== undefined) need(typeof c.element === 'string' && ID_RE.test(c.element), 'A comment element id is not valid.');
  return c;
}

/** Where a name is used in the design: element styles, attributes, interactions, states and tweaks. Used for refusals. */
export function usesOf(design: Design, kind: 'token' | 'state' | 'component' | 'asset' | 'page', name: string): string[] {
  const places = new Set<string>();
  const cssRef = new RegExp(`var\\(--${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[),\\s]`);
  const scan = (root: DesignElement, where: string) => {
    const walk = (el: DesignElement) => {
      if (kind === 'token' && Object.values(el.style).some((v) => cssRef.test(`${v})`))) places.add(where);
      if (kind === 'state' && (el.when?.state === name || (el.interactions ?? []).some((i) => 'state' in i && i.state === name))) places.add(where);
      if (kind === 'component' && el.component?.id === name) places.add(where);
      if (kind === 'asset' && el.attrs && Object.values(el.attrs).includes(`asset:${name}`)) places.add(where);
      for (const child of el.children) if (isEl(child)) walk(child);
    };
    walk(root);
  };
  for (const board of design.boards) scan(board.root, `board "${board.name}"`);
  for (const component of design.components) scan(component.root, `component "${component.name}"`);
  if (kind === 'token') for (const tweak of design.tweaks) if ('token' in tweak && tweak.token === name) places.add(`tweak "${tweak.label}"`);
  if (kind === 'state') for (const tweak of design.tweaks) if (tweak.control === 'switch' && tweak.state === name) places.add(`tweak "${tweak.label}"`);
  if (kind === 'asset') for (const note of design.notes) if (note.asset === name) places.add(`note on page ${note.page}`);
  if (kind === 'page') for (const board of design.boards) if (board.page === name) places.add(`board "${board.name}"`);
  return [...places];
}

function describeUses(what: string, places: string[]): string {
  const shown = places.slice(0, 5).join(', ');
  return `${what} is in use on ${shown}${places.length > 5 ? ` and ${places.length - 5} more` : ''}. Remove it from there first.`;
}

interface Found {
  el: DesignElement;
  /** Indexes into each parent's children, from the board root. Empty for the root. */
  path: number[];
  /** Each ancestor, from the root down to the parent. */
  parents: DesignElement[];
}

function findIn(root: DesignElement, id: string): Found | null {
  const path: number[] = [];
  const parents: DesignElement[] = [];
  const walk = (el: DesignElement): Found | null => {
    if (el.id === id) return { el, path: path.slice(), parents: parents.slice() };
    for (let i = 0; i < el.children.length; i++) {
      const child = el.children[i]!;
      if (!isEl(child)) continue;
      path.push(i);
      parents.push(el);
      const hit = walk(child);
      if (hit) return hit;
      path.pop();
      parents.pop();
    }
    return null;
  };
  return walk(root);
}

/** Copies only the elements on the path, so everything else is shared with the input. */
function updateAt(root: DesignElement, path: number[], transform: (el: DesignElement) => DesignElement): DesignElement {
  if (path.length === 0) return transform(root);
  const [index, ...rest] = path as [number, ...number[]];
  const children = root.children.slice();
  children[index] = updateAt(children[index] as DesignElement, rest, transform);
  return { ...root, children };
}

function withText(el: DesignElement, text: string): DesignElement {
  const first = el.children.findIndex(isText);
  let children: DesignNode[];
  if (text === '') children = el.children.filter((c) => !isText(c));
  else if (first < 0) children = [{ text }, ...el.children];
  else {
    children = [];
    el.children.forEach((c, i) => {
      if (i === first) children.push({ text });
      else if (!isText(c)) children.push(c);
    });
  }
  return { ...el, children };
}

/** What one operation did: the operation as applied, and the operations that take it back. */
type OpResult = { op: DesignOp; inverse: DesignOp[] };

class Draft {
  design: Design;
  /** Keys of the design whose arrays this change has already copied. */
  private owned = new Set<keyof Design>();
  readonly ids = new Set<string>();
  readonly touched = new Set<string>();
  readonly unlocked: boolean;
  /** Elements per board as this change leaves them, counted once and then kept up to date. */
  private counts = new Map<string, number>();

  constructor(design: Design, undo: boolean) {
    this.design = design;
    this.unlocked = undo;
    for (const board of design.boards) collectIds(board.root, this.ids);
    for (const component of design.components) collectIds(component.root, this.ids);
  }

  private own<K extends keyof Design>(key: K): Design[K] {
    if (!this.owned.has(key)) {
      const current = this.design[key];
      const copy = Array.isArray(current) ? current.slice() : { ...(current as object) };
      this.design = { ...this.design, [key]: copy };
      this.owned.add(key);
    }
    return this.design[key];
  }

  private touch(...items: string[]): void {
    for (const item of items) this.touched.add(item);
  }

  /** Every element under `el`, its words and its child list: a change of any of them conflicts with this one. */
  private touchTree(el: DesignElement): void {
    for (const id of treeIds(el)) this.touch(`el:${id}`, `kids:${id}`);
  }

  private boardIndex(id: string): number {
    const index = this.design.boards.findIndex((b) => b.id === id);
    if (index < 0) throw gone(`There is no board "${id}".`);
    return index;
  }

  private locate(boardId: string, id: string): { bi: number; board: Board; found: Found } {
    const bi = this.boardIndex(boardId);
    const board = this.design.boards[bi]!;
    const found = findIn(board.root, id);
    if (!found) throw gone(`There is no element "${id}" on board "${board.name}". It may have been removed.`);
    return { bi, board, found };
  }

  private writeRoot(bi: number, root: DesignElement): void {
    const boards = this.own('boards');
    boards[bi] = { ...boards[bi]!, root };
  }

  private edit(boardId: string, id: string, transform: (el: DesignElement) => DesignElement): void {
    const { bi, board, found } = this.locate(boardId, id);
    this.writeRoot(bi, updateAt(board.root, found.path, transform));
  }

  private assertUnlocked(el: DesignElement, what: string): void {
    if (!this.unlocked && el.locked) throw locked(`"${el.name ?? el.id}" is locked, so it cannot be ${what}. Unlock it first.`);
  }

  /** Moves a board's element count by `delta` and refuses growth past the limits. `rootBefore` is only read the first time. */
  private bump(boardId: string, rootBefore: DesignElement, delta: number): void {
    const next = (this.counts.get(boardId) ?? countElements(rootBefore)) + delta;
    if (delta > 0 && next > LIMITS.elementsPerBoard) throw invalid(`A board may hold at most ${LIMITS.elementsPerBoard.toLocaleString('en-AU')} elements; this one would hold ${next.toLocaleString('en-AU')}.`);
    if (delta > 0 && this.ids.size > LIMITS.elements) throw invalid(`A design may hold at most ${LIMITS.elements.toLocaleString('en-AU')} elements.`);
    this.counts.set(boardId, next);
  }

  /** Puts an item in a list by its id. Keeps its place unless a position is given. Returns the operation that takes it back. */
  private putItem<T extends object>(key: 'notes' | 'tokens' | 'tweaks' | 'components' | 'comments' | 'pages', item: T, idOf: (x: T) => string, index: number | undefined, makePut: (x: T, at: number) => DesignOp, makeRemove: (id: string) => DesignOp): { op: DesignOp; inverse: DesignOp } {
    const list = this.own(key) as T[];
    const id = idOf(item);
    const at = list.findIndex((x) => idOf(x) === id);
    if (at < 0) {
      const pos = indexOf(index, list.length, 'The position') ?? list.length;
      list.splice(pos, 0, item);
      return { op: makePut(item, pos), inverse: makeRemove(id) };
    }
    const old = list[at]!;
    list.splice(at, 1);
    const pos = index === undefined ? at : (indexOf(index, list.length, 'The position') ?? at);
    list.splice(pos, 0, item);
    return { op: makePut(item, pos), inverse: makePut(old, at) };
  }

  private removeItem<T extends object>(key: 'notes' | 'tokens' | 'tweaks' | 'components' | 'comments' | 'pages', id: string, idOf: (x: T) => string, what: string, makePut: (x: T, at: number) => DesignOp): DesignOp {
    const list = this.own(key) as T[];
    const at = list.findIndex((x) => idOf(x) === id);
    if (at < 0) throw gone(`There is no ${what} "${id}".`);
    const [old] = list.splice(at, 1) as [T];
    return makePut(old, at);
  }

  apply(op: DesignOp): { op: DesignOp; inverse: DesignOp[] } {
    need(isObj(op) && typeof (op as { op?: unknown }).op === 'string', 'An operation has no kind.');
    switch (op.op) {
      case 'text':
        return this.opText(op);
      case 'style':
        return this.opStyle(op);
      case 'attrs':
        return this.opAttrs(op);
      case 'props':
        return this.opProps(op);
      case 'insert':
        return this.opInsert(op);
      case 'move':
        return this.opMove(op);
      case 'remove':
        return this.opRemove(op);
      case 'replace':
        return this.opReplace(op);
      case 'board.add':
        return this.opBoardAdd(op);
      case 'board.set':
        return this.opBoardSet(op);
      case 'board.order':
        return this.opBoardOrder(op);
      case 'board.remove':
        return this.opBoardRemove(op);
      case 'note.put':
        return this.opNotePut(op);
      case 'note.remove':
        return this.opNoteRemove(op);
      case 'page.put':
        return this.opPagePut(op);
      case 'page.remove':
        return this.opPageRemove(op);
      case 'token.put':
        return this.opTokenPut(op);
      case 'token.remove':
        return this.opTokenRemove(op);
      case 'tweak.put':
        return this.opTweakPut(op);
      case 'tweak.remove':
        return this.opTweakRemove(op);
      case 'state.put':
        return this.opStatePut(op);
      case 'state.remove':
        return this.opStateRemove(op);
      case 'component.put':
        return this.opComponentPut(op);
      case 'component.remove':
        return this.opComponentRemove(op);
      case 'comment.put':
        return this.opCommentPut(op);
      case 'comment.remove':
        return this.opCommentRemove(op);
      case 'asset.put':
        return this.opAssetPut(op);
      case 'asset.remove':
        return this.opAssetRemove(op);
      case 'title':
        return this.opTitle(op);
      default:
        throw invalid(`The operation "${String((op as { op: string }).op)}" is not known.`);
    }
  }

  private opText(op: Extract<DesignOp, { op: 'text' }>): OpResult {
    need(typeof op.text === 'string' && op.text.length <= LIMITS.textChars, `Text is up to ${LIMITS.textChars.toLocaleString('en-AU')} characters.`);
    const { found } = this.locate(op.board, op.id);
    const before = found.el;
    const runs = before.children.flatMap((c, i) => (isText(c) ? [i] : []));
    // The common case is exact with a text op alone, and touches only the element's own words, so a child added since is kept.
    // Several text runs, or removing the only one (which would not put it back in the same place), keep the whole element.
    if (runs.length <= 1 && !(op.text === '' && runs.length === 1)) {
      const old = runs.length === 1 ? (before.children[runs[0]!] as { text: string }).text : '';
      this.touch(`el:${op.id}`);
      this.edit(op.board, op.id, (el) => withText(el, op.text));
      return { op, inverse: [{ op: 'text', board: op.board, id: op.id, text: old }] };
    }
    this.touchTree(before);
    this.edit(op.board, op.id, (el) => withText(el, op.text));
    this.touchTree(withText(before, op.text));
    return { op, inverse: [{ op: 'replace', board: op.board, id: op.id, element: before }] };
  }

  private opStyle(op: Extract<DesignOp, { op: 'style' }>): OpResult {
    need(isObj(op.set), 'A style change needs a set of styles.');
    const { found } = this.locate(op.board, op.id);
    const before = found.el;
    const inverse: Record<string, string> = {};
    for (const [prop, val] of Object.entries(op.set)) {
      need(CSS_NAME_RE.test(prop) && CSS_PROPS.has(prop), `The style "${prop}" is not allowed.${/[A-Z]/.test(prop) ? ` Write it as the CSS name with dashes, such as ${prop.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}.` : ''}`);
      need(typeof val === 'string', `The style "${prop}" must be text.`);
      const problem = cssValueProblem(val, prop);
      need(!problem, `The style "${prop}": ${problem}`);
      inverse[prop] = before.style[prop] ?? '';
    }
    this.touch(`el:${op.id}`);
    this.edit(op.board, op.id, (el) => {
      const style = { ...el.style };
      for (const [prop, val] of Object.entries(op.set)) {
        if (val === '') delete style[prop];
        else style[prop] = val;
      }
      return { ...el, style };
    });
    return { op, inverse: [{ op: 'style', board: op.board, id: op.id, set: inverse }] };
  }

  private opAttrs(op: Extract<DesignOp, { op: 'attrs' }>): OpResult {
    need(isObj(op.set), 'An attribute change needs a set of attributes.');
    const { found } = this.locate(op.board, op.id);
    const before = found.el;
    const inverse: Record<string, string> = {};
    for (const [name, val] of Object.entries(op.set)) {
      need(ATTR_NAME_RE.test(name), `The attribute name "${name}" is not valid.`);
      need(typeof val === 'string', `The attribute "${name}" must be text.`);
      if (val !== '') {
        const problem = attrProblem(name, val);
        need(!problem, problem ?? '');
      }
      inverse[name] = before.attrs?.[name] ?? '';
    }
    this.touch(`el:${op.id}`);
    this.edit(op.board, op.id, (el) => {
      const attrs = { ...(el.attrs ?? {}) };
      for (const [name, val] of Object.entries(op.set)) {
        if (val === '') delete attrs[name];
        else attrs[name] = val;
      }
      const next: DesignElement = { ...el, attrs };
      // An empty list is no list, so undo gives back the element exactly as it was.
      if (Object.keys(attrs).length === 0) delete next.attrs;
      return next;
    });
    return { op, inverse: [{ op: 'attrs', board: op.board, id: op.id, set: inverse }] };
  }

  private opProps(op: Extract<DesignOp, { op: 'props' }>): OpResult {
    need(isObj(op.set), 'A property change needs a set of properties.');
    for (const key of Object.keys(op.set)) need(PROPS_KEYS.has(key), `An element cannot set "${key}" this way.`);
    const { found } = this.locate(op.board, op.id);
    const before = found.el;
    this.touchTree(before);
    // A null takes the property away; only `interactions` and `when` may be removed that way.
    const next: Record<string, unknown> = { ...before };
    for (const [key, value] of Object.entries(op.set as Record<string, unknown>)) {
      need(value !== null || key === 'when' || key === 'interactions', `"${key}" cannot be removed.`);
      if (value === null) delete next[key];
      else next[key] = value;
    }
    checkElement(next, found.path.length + 1);
    this.edit(op.board, op.id, () => next as unknown as DesignElement);
    this.touchTree(next as unknown as DesignElement);
    return { op, inverse: [{ op: 'replace', board: op.board, id: op.id, element: before }] };
  }

  private opInsert(op: Extract<DesignOp, { op: 'insert' }>): OpResult {
    const at: Place = op.at;
    need(isObj(at) && typeof at.parent === 'string', 'An insert needs a parent element.');
    const bi = this.boardIndex(op.board);
    const { found: parent } = this.locate(op.board, at.parent);
    const checked = checkElement(op.element, 1);
    need(parent.path.length + 1 + depthOf(checked) <= LIMITS.depth, `Elements may nest at most ${LIMITS.depth} levels deep.`);
    const element = freshen(checked, this.ids);
    const pos = indexOf(at.index, parent.el.children.length, 'The position');
    const index = pos ?? parent.el.children.length;
    this.bump(op.board, this.design.boards[bi]!.root, countElements(element));
    this.touch(`kids:${at.parent}`);
    this.touchTree(element);
    this.edit(op.board, at.parent, (el) => {
      const children = el.children.slice();
      children.splice(index, 0, element);
      return { ...el, children };
    });
    return { op: { op: 'insert', board: op.board, at: { parent: at.parent, index }, element }, inverse: [{ op: 'remove', board: op.board, id: element.id }] };
  }

  private opMove(op: Extract<DesignOp, { op: 'move' }>): OpResult {
    const { found, bi, board } = this.locate(op.board, op.id);
    need(found.path.length > 0, 'A board’s root cannot be moved. Move the board instead.');
    this.assertUnlocked(found.el, 'moved');
    const target = this.locate(op.board, op.at.parent).found;
    need(!(target.path.length >= found.path.length && found.path.every((v, i) => target.path[i] === v)), 'An element cannot be moved into itself or into its own children.');
    need(target.path.length + 1 + depthOf(found.el) <= LIMITS.depth, `Elements may nest at most ${LIMITS.depth} levels deep.`);
    const oldParent = found.parents[found.parents.length - 1]!;
    const oldIndex = found.path[found.path.length - 1]!;
    this.touchTree(found.el);
    this.touch(`kids:${oldParent.id}`, `kids:${op.at.parent}`);
    this.writeRoot(bi, updateAt(board.root, found.path.slice(0, -1), (p) => ({ ...p, children: p.children.filter((_, i) => i !== oldIndex) })));
    const moved = this.design.boards[bi]!;
    const newTarget = findIn(moved.root, op.at.parent)!;
    const pos = indexOf(op.at.index, newTarget.el.children.length, 'The position') ?? newTarget.el.children.length;
    this.writeRoot(bi, updateAt(moved.root, newTarget.path, (p) => {
      const children = p.children.slice();
      children.splice(pos, 0, found.el);
      return { ...p, children };
    }));
    const landed = findIn(this.design.boards[bi]!.root, op.id)!;
    const finalIndex = landed.path[landed.path.length - 1]!;
    const finalParent = landed.parents[landed.parents.length - 1]!;
    return { op: { op: 'move', board: op.board, id: op.id, at: { parent: finalParent.id, index: finalIndex } }, inverse: [{ op: 'move', board: op.board, id: op.id, at: { parent: oldParent.id, index: oldIndex } }] };
  }

  private opRemove(op: Extract<DesignOp, { op: 'remove' }>): OpResult {
    const { found, bi, board } = this.locate(op.board, op.id);
    need(found.path.length > 0, 'A board’s root cannot be removed. Remove the board instead.');
    this.assertUnlocked(found.el, 'removed');
    const parent = found.parents[found.parents.length - 1]!;
    const index = found.path[found.path.length - 1]!;
    this.bump(op.board, board.root, -countElements(found.el));
    this.touchTree(found.el);
    this.touch(`kids:${parent.id}`);
    removeIds(found.el, this.ids);
    this.writeRoot(bi, updateAt(board.root, found.path.slice(0, -1), (p) => ({ ...p, children: p.children.filter((_, i) => i !== index) })));
    return { op, inverse: [{ op: 'insert', board: op.board, at: { parent: parent.id, index }, element: found.el }] };
  }

  private opReplace(op: Extract<DesignOp, { op: 'replace' }>): OpResult {
    const { found, bi, board } = this.locate(op.board, op.id);
    this.assertUnlocked(found.el, 'replaced');
    const checked = checkElement(op.element, found.path.length + 1);
    need(checked.id === op.id, 'A replacement keeps the id of the element it replaces.');
    need(found.path.length + depthOf(checked) <= LIMITS.depth, `Elements may nest at most ${LIMITS.depth} levels deep.`);
    const before = found.el;
    this.bump(op.board, board.root, countElements(checked) - countElements(before));
    this.touchTree(before);
    removeIds(before, this.ids);
    const element = freshen(checked, this.ids);
    this.touchTree(element);
    this.writeRoot(bi, updateAt(board.root, found.path, () => element));
    return { op: { ...op, element }, inverse: [{ op: 'replace', board: op.board, id: op.id, element: before }] };
  }

  private opBoardAdd(op: Extract<DesignOp, { op: 'board.add' }>): OpResult {
    need(isObj(op.board), 'A board must be an object.');
    const incoming = op.board as Board;
    need(this.design.boards.length < LIMITS.boards, `A design may hold at most ${LIMITS.boards} boards.`);
    need(typeof incoming.id === 'string' && ID_RE.test(incoming.id), 'A board needs an id of letters, digits, - and _.');
    need(typeof incoming.name === 'string' && incoming.name.length <= 120, 'A board name is text of up to 120 characters.');
    need(typeof incoming.kind === 'string' && KINDS.has(incoming.kind), 'That board kind is not allowed.');
    checkBoardFields({ page: incoming.page, x: incoming.x, y: incoming.y, w: incoming.w, h: incoming.h }, this.design);
    const root = checkElement(incoming.root, 1);
    const taken = new Set(this.design.boards.map((b) => b.id));
    const id = taken.has(incoming.id) ? uniqueId(incoming.id, taken) : incoming.id;
    const fresh = freshen(root, this.ids);
    const board: Board = { ...incoming, id, root: fresh };
    // The board is new, so it starts from no elements. Left to bump, its elements were counted twice.
    this.counts.set(id, 0);
    this.bump(id, fresh, countElements(fresh));
    const boards = this.own('boards');
    const pos = indexOf(op.index, boards.length, 'The position') ?? boards.length;
    boards.splice(pos, 0, board);
    this.touch(`board:${id}`);
    this.touchTree(fresh);
    return { op: { op: 'board.add', board, index: pos }, inverse: [{ op: 'board.remove', board: id }] };
  }

  private opBoardSet(op: Extract<DesignOp, { op: 'board.set' }>): OpResult {
    need(isObj(op.set), 'A board change needs a set of fields.');
    const bi = this.boardIndex(op.board);
    const board = this.design.boards[bi]!;
    checkBoardFields(op.set as Obj, this.design);
    if (!this.unlocked && board.locked && Object.keys(op.set).some((k) => BOARD_GEOMETRY.has(k))) throw locked(`Board "${board.name}" is locked, so it cannot be moved or resized. Unlock it first.`);
    this.touch(`board:${op.board}`);
    const boards = this.own('boards');
    boards[bi] = { ...board, ...(op.set as Partial<Board>) };
    const keys = Object.keys(op.set) as Array<keyof Board>;
    if (keys.every((k) => k in board)) {
      const previous = Object.fromEntries(keys.map((k) => [k, board[k]])) as Partial<Board>;
      return { op, inverse: [{ op: 'board.set', board: op.board, set: previous }] };
    }
    return { op, inverse: [{ op: 'board.remove', board: op.board }, { op: 'board.add', board, index: bi }] };
  }

  private opBoardOrder(op: Extract<DesignOp, { op: 'board.order' }>): OpResult {
    need(Array.isArray(op.order), 'A board order is a list of board ids.');
    const current = this.design.boards.map((b) => b.id);
    need(current.length === op.order.length && new Set(op.order).size === op.order.length && op.order.every((id) => current.includes(id)), 'The new board order must list every board once.');
    this.design.boards.forEach((b, i) => {
      const newIndex = op.order.indexOf(b.id);
      if (!this.unlocked && b.locked && newIndex !== i) throw locked(`Board "${b.name}" is locked, so its place in the order cannot change.`);
    });
    const byId = new Map(this.design.boards.map((b) => [b.id, b]));
    this.design = { ...this.design, boards: op.order.map((id) => byId.get(id)!) };
    this.owned.add('boards');
    this.touch(...op.order.map((id) => `board:${id}`));
    return { op, inverse: [{ op: 'board.order', order: current }] };
  }

  private opBoardRemove(op: Extract<DesignOp, { op: 'board.remove' }>): OpResult {
    const bi = this.boardIndex(op.board);
    const board = this.design.boards[bi]!;
    if (!this.unlocked && board.locked) throw locked(`Board "${board.name}" is locked, so it cannot be removed. Unlock it first.`);
    this.touch(`board:${op.board}`);
    this.touchTree(board.root);
    removeIds(board.root, this.ids);
    this.counts.delete(op.board);
    const boards = this.own('boards');
    boards.splice(bi, 1);
    return { op, inverse: [{ op: 'board.add', board, index: bi }] };
  }

  private opNotePut(op: Extract<DesignOp, { op: 'note.put' }>): OpResult {
    const note = checkNote(op.note, this.design);
    this.touch(`note:${note.id}`);
    const r = this.putItem('notes', note, (n) => n.id, op.index, (n, at) => ({ op: 'note.put', note: n, index: at }), (id) => ({ op: 'note.remove', id }));
    return { op: r.op, inverse: [r.inverse] };
  }

  private opNoteRemove(op: Extract<DesignOp, { op: 'note.remove' }>): OpResult {
    this.touch(`note:${op.id}`);
    const put = this.removeItem<CanvasNote>('notes', op.id, (n) => n.id, 'note', (n, at) => ({ op: 'note.put', note: n, index: at }));
    return { op, inverse: [put] };
  }

  private opPagePut(op: Extract<DesignOp, { op: 'page.put' }>): OpResult {
    const page = op.page;
    need(isObj(page) && typeof page.id === 'string' && ID_RE.test(page.id), 'A page needs an id of letters, digits, - and _.');
    need(typeof page.name === 'string' && page.name.length > 0 && page.name.length <= 80, 'A page name is text of 1 to 80 characters.');
    this.touch(`page:${page.id}`);
    const r = this.putItem('pages', { ...page }, (p) => p.id, op.index, (p, at) => ({ op: 'page.put', page: p, index: at }), (id) => ({ op: 'page.remove', id }));
    return { op: r.op, inverse: [r.inverse] };
  }

  private opPageRemove(op: Extract<DesignOp, { op: 'page.remove' }>): OpResult {
    const places = usesOf(this.design, 'page', op.id);
    if (places.length) throw invalid(describeUses(`The page "${op.id}"`, places));
    need(this.design.pages.length > 1, 'A design needs at least one page.');
    this.touch(`page:${op.id}`);
    const put = this.removeItem<{ id: string; name: string }>('pages', op.id, (p) => p.id, 'page', (p, at) => ({ op: 'page.put', page: p, index: at }));
    return { op, inverse: [put] };
  }

  private opTokenPut(op: Extract<DesignOp, { op: 'token.put' }>): OpResult {
    const token = checkToken(op.token);
    this.touch(`token:${token.name}`);
    const r = this.putItem('tokens', token, (t) => t.name, op.index, (t, at) => ({ op: 'token.put', token: t, index: at }), (name) => ({ op: 'token.remove', name }));
    return { op: r.op, inverse: [r.inverse] };
  }

  private opTokenRemove(op: Extract<DesignOp, { op: 'token.remove' }>): OpResult {
    const places = usesOf(this.design, 'token', op.name);
    if (places.length) throw invalid(describeUses(`The token "${op.name}"`, places));
    this.touch(`token:${op.name}`);
    const put = this.removeItem<Token>('tokens', op.name, (t) => t.name, 'token', (t, at) => ({ op: 'token.put', token: t, index: at }));
    return { op, inverse: [put] };
  }

  private opTweakPut(op: Extract<DesignOp, { op: 'tweak.put' }>): OpResult {
    const tweak = checkTweak(op.tweak);
    this.touch(`tweak:${tweak.id}`);
    const r = this.putItem('tweaks', tweak, (t) => t.id, op.index, (t, at) => ({ op: 'tweak.put', tweak: t, index: at }), (id) => ({ op: 'tweak.remove', id }));
    return { op: r.op, inverse: [r.inverse] };
  }

  private opTweakRemove(op: Extract<DesignOp, { op: 'tweak.remove' }>): OpResult {
    this.touch(`tweak:${op.id}`);
    const put = this.removeItem<Tweak>('tweaks', op.id, (t) => t.id, 'tweak', (t, at) => ({ op: 'tweak.put', tweak: t, index: at }));
    return { op, inverse: [put] };
  }

  private opStatePut(op: Extract<DesignOp, { op: 'state.put' }>): OpResult {
    need(typeof op.name === 'string' && TOKEN_NAME_RE.test(op.name), 'A state name is lower-case letters, digits and dashes.');
    need(typeof op.value === 'string' && op.value.length <= 200, 'A state value is text of up to 200 characters.');
    const had = Object.prototype.hasOwnProperty.call(this.design.states, op.name);
    const previous = this.design.states[op.name];
    this.touch(`state:${op.name}`);
    this.design = { ...this.design, states: { ...this.design.states, [op.name]: op.value } };
    this.owned.add('states');
    return { op, inverse: [had ? { op: 'state.put', name: op.name, value: previous! } : { op: 'state.remove', name: op.name }] };
  }

  private opStateRemove(op: Extract<DesignOp, { op: 'state.remove' }>): OpResult {
    if (!Object.prototype.hasOwnProperty.call(this.design.states, op.name)) throw gone(`There is no state "${op.name}".`);
    const places = usesOf(this.design, 'state', op.name);
    if (places.length) throw invalid(describeUses(`The state "${op.name}"`, places));
    const value = this.design.states[op.name]!;
    const states = { ...this.design.states };
    delete states[op.name];
    this.design = { ...this.design, states };
    this.owned.add('states');
    this.touch(`state:${op.name}`);
    return { op, inverse: [{ op: 'state.put', name: op.name, value }] };
  }

  private opComponentPut(op: Extract<DesignOp, { op: 'component.put' }>): OpResult {
    const component = op.component;
    need(isObj(component) && typeof component.id === 'string' && ID_RE.test(component.id), 'A component needs an id of letters, digits, - and _.');
    need(typeof component.name === 'string' && component.name.length > 0 && component.name.length <= 120, 'A component name is text of 1 to 120 characters.');
    const root = checkElement(component.root, 1);
    const existing = this.design.components.find((c) => c.id === component.id);
    if (existing) removeIds(existing.root, this.ids);
    const fresh = freshen(root, this.ids);
    this.touch(`component:${component.id}`);
    this.touchTree(fresh);
    const r = this.putItem('components', { id: component.id, name: component.name, root: fresh }, (c) => c.id, op.index, (c, at) => ({ op: 'component.put', component: c, index: at }), (id) => ({ op: 'component.remove', id }));
    return { op: r.op, inverse: [r.inverse] };
  }

  private opComponentRemove(op: Extract<DesignOp, { op: 'component.remove' }>): OpResult {
    const places = usesOf(this.design, 'component', op.id);
    if (places.length) throw invalid(describeUses(`The component "${op.id}"`, places));
    this.touch(`component:${op.id}`);
    const at = this.design.components.findIndex((c) => c.id === op.id);
    if (at < 0) throw gone(`There is no component "${op.id}".`);
    const old = this.design.components[at]!;
    removeIds(old.root, this.ids);
    const put = this.removeItem<Design['components'][number]>('components', op.id, (c) => c.id, 'component', (c, index) => ({ op: 'component.put', component: c, index }));
    return { op, inverse: [put] };
  }

  private opCommentPut(op: Extract<DesignOp, { op: 'comment.put' }>): OpResult {
    const comment = checkComment(op.comment, this.design);
    this.touch(`comment:${comment.id}`);
    const r = this.putItem('comments', comment, (c) => c.id, op.index, (c, at) => ({ op: 'comment.put', comment: c, index: at }), (id) => ({ op: 'comment.remove', id }));
    return { op: r.op, inverse: [r.inverse] };
  }

  private opCommentRemove(op: Extract<DesignOp, { op: 'comment.remove' }>): OpResult {
    this.touch(`comment:${op.id}`);
    const put = this.removeItem<Comment>('comments', op.id, (c) => c.id, 'comment', (c, at) => ({ op: 'comment.put', comment: c, index: at }));
    return { op, inverse: [put] };
  }

  private opAssetPut(op: Extract<DesignOp, { op: 'asset.put' }>): OpResult {
    need(typeof op.id === 'string' && ID_RE.test(op.id), 'An asset needs an id of letters, digits, - and _.');
    const a = op.asset;
    need(isObj(a) && typeof a.file === 'string' && FILE_RE.test(a.file), 'An asset file name is not valid.');
    need(typeof a.mime === 'string' && a.mime.length <= 100, 'An asset needs a type.');
    need(typeof a.name === 'string' && a.name.length <= 200, 'An asset name is up to 200 characters.');
    const had = Object.prototype.hasOwnProperty.call(this.design.assets, op.id);
    const previous = this.design.assets[op.id];
    this.touch(`asset:${op.id}`);
    this.design = { ...this.design, assets: { ...this.design.assets, [op.id]: op.asset } };
    this.owned.add('assets');
    return { op, inverse: [had ? { op: 'asset.put', id: op.id, asset: previous! } : { op: 'asset.remove', id: op.id }] };
  }

  private opAssetRemove(op: Extract<DesignOp, { op: 'asset.remove' }>): OpResult {
    if (!Object.prototype.hasOwnProperty.call(this.design.assets, op.id)) throw gone(`There is no asset "${op.id}".`);
    const places = usesOf(this.design, 'asset', op.id);
    if (places.length) throw invalid(describeUses(`The asset "${op.id}"`, places));
    const previous = this.design.assets[op.id]!;
    const assets = { ...this.design.assets };
    delete assets[op.id];
    this.design = { ...this.design, assets };
    this.owned.add('assets');
    this.touch(`asset:${op.id}`);
    return { op, inverse: [{ op: 'asset.put', id: op.id, asset: previous }] };
  }

  private opTitle(op: Extract<DesignOp, { op: 'title' }>): OpResult {
    need(typeof op.title === 'string' && op.title.length <= 200, 'A title is text of up to 200 characters.');
    const previous = this.design.title;
    this.design = { ...this.design, title: op.title };
    this.touch('title');
    return { op, inverse: [{ op: 'title', title: previous }] };
  }
}

/**
 * Applies the operations in order. Either every one applies and the result is returned, or none does and the reason is named.
 * `undo: true` is for playing back an undo; it skips the lock check (see the header).
 */
export function applyOps(design: Design, ops: DesignOp[], options: { undo?: boolean } = {}): OpOutcome {
  if (!Array.isArray(ops)) return { ok: false, why: 'invalid', detail: 'The change has no list of operations.' };
  if (ops.length > LIMITS.opsPerChange) return { ok: false, why: 'invalid', detail: `A change may hold at most ${LIMITS.opsPerChange} operations; this one has ${ops.length}.` };
  const draft = new Draft(design, options.undo === true);
  const applied: DesignOp[] = [];
  const inverses: DesignOp[][] = [];
  try {
    for (const op of ops) {
      const done = draft.apply(op);
      applied.push(done.op);
      inverses.push(done.inverse);
    }
  } catch (error) {
    if (error instanceof OpError) return { ok: false, why: error.why, detail: error.message };
    // A malformed operation from a model must be refused with a reason, never crash the change.
    return { ok: false, why: 'invalid', detail: 'One of the changes is malformed, so none of them were applied.' };
  }
  const undo = inverses.reverse().flat();
  return { ok: true, design: draft.design, applied, undo, touched: [...draft.touched] };
}

/**
 * What an operation reads or changes, by its own fields. `el:<id>` is an element (its words, style, attributes and
 * properties), `kids:<id>` is the list of its children; other items are prefixed with their kind. A change to an element
 * and a change to its child list do not conflict, so a person's words and the agent's new child can both stand.
 */
export function touches(op: DesignOp): string[] {
  switch (op.op) {
    case 'text':
    case 'style':
    case 'attrs':
    case 'props':
    case 'replace':
    case 'remove':
      return [`el:${op.id}`];
    case 'move':
      return [`el:${op.id}`, `kids:${op.at.parent}`];
    case 'insert':
      return [`kids:${op.at.parent}`];
    case 'board.add':
      return [`board:${op.board.id}`];
    case 'board.set':
    case 'board.remove':
      return [`board:${op.board}`];
    case 'board.order':
      return op.order.map((id) => `board:${id}`);
    case 'note.put':
      return [`note:${op.note.id}`];
    case 'note.remove':
      return [`note:${op.id}`];
    case 'page.put':
      return [`page:${op.page.id}`];
    case 'page.remove':
      return [`page:${op.id}`];
    case 'token.put':
      return [`token:${op.token.name}`];
    case 'token.remove':
      return [`token:${op.name}`];
    case 'tweak.put':
      return [`tweak:${op.tweak.id}`];
    case 'tweak.remove':
      return [`tweak:${op.id}`];
    case 'state.put':
    case 'state.remove':
      return [`state:${op.name}`];
    case 'component.put':
      return [`component:${op.component.id}`];
    case 'component.remove':
      return [`component:${op.id}`];
    case 'comment.put':
      return [`comment:${op.comment.id}`];
    case 'comment.remove':
      return [`comment:${op.id}`];
    case 'asset.put':
    case 'asset.remove':
      return [`asset:${op.id}`];
    case 'title':
      return ['title'];
    default:
      return [];
  }
}
