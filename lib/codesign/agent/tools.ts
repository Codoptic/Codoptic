/**
 * The agent's tools for Codesign. Seven, each with few arguments and forgiving input, so a small free model can use them.
 * Every change becomes a list of design operations and goes through the core's `apply`, which decides whether it still fits.
 * A refused change answers with the present state of what it touched and one sentence on what to do. Nothing here
 * reads or writes files, pages or the network; the route supplies the port that does.
 */
import type { Board, BoardBoxes, BoardKind, ChangeRequest, ChangeResult, Design, DesignElement, DesignNode, DesignOp, Token } from '../types';
import { checkDesign } from '../checks';
import { markerIn } from '../checks/content';
import { directTextOf, walkVisible } from '../checks/context';
import { findLayout } from '../layouts';
import { CLAIM_FAMILIES, factsNotGiven, isMadeUpPerson } from './figures';
import { fixPictures } from './pictures-fix';
import { applyDefaults } from './defaults';
import { tidyStyles } from './style-names';
import { LAYOUT_TOOL_SPECS, blankBoardFor, fillBoardTool, planDesignTool, switchLayoutTool } from './layout-tools';
import type { DesignPlan } from './plan';
import type { Overflow } from '../layouts/fill';
import type { FillOk } from '../layouts/types';

/** What the core provides. The route wires the real one; tests pass a fake. */
export interface ToolPort {
  read(): Design;
  apply(req: ChangeRequest): ChangeResult;
  /** The board as compact HTML with an id on every element. */
  boardHtml(design: Design, boardId: string): string;
  /** One element as compact HTML, or undefined when it is not on the board. */
  elementHtml(design: Design, boardId: string, elementId: string): string | undefined;
  parseBoardHtml(html: string): ParsedHtml;
  /** Keeps a model page's own look by resolving its styles at the board's size. Optional: a port without it keeps the markup as it is. */
  resolvePage?(html: string, size: { w: number; h: number }): Promise<{ html: string; notes: string[] }>;
  parseFragment(html: string): { ok: true; element: DesignElement; dropped?: Dropped[] } | { ok: false; error: string };
  /** The measured boxes of a board, when a preview has drawn it. */
  measure(design: Design, boardId: string): BoardBoxes | undefined | Promise<BoardBoxes | undefined>;
  newId(): string;
  /** Makes a picture through image_gen when it is installed; otherwise absent. */
  makePicture?(prompt: string, confirm?: string): Promise<{ assetId: string } | { error: string } | { offer: { jobId: string; price: string; model: string } }>;
  /** Stages a hand-off package for Code from the design as it is now. Starts nothing and writes into no project. */
  handoff?(boardIds: string[] | undefined): Promise<{ stamp: string; files: string[] } | { error: string }>;
  /** Draws a filled layout board in the browser and returns the words that overflow. Without it, boards are not measured. */
  measureFilled?(filled: FillOk): Promise<Overflow[]>;
  /** Builds a checked plan: its boards are filled side by side and shown as each is ready. Returns one summary line per board. */
  buildPlan?(plan: DesignPlan): Promise<string>;
  /** The person's own words in this design, for telling a given fact from a made-up one. */
  given?(): string;
  /** Saves what has been applied so far, so a board shows on the canvas as soon as it is ready. */
  publish?(): Promise<void>;
}

/** What the HTML reader kept, and what it left out (scripts, event handlers and the like), so the reply can say so. */
export interface Dropped {
  what: string;
  reason: string;
}

export type ParsedHtml = { ok: true; root: DesignElement; dropped?: Dropped[] } | { ok: false; error: string };

export interface ToolOutput {
  /** What the model is sent. It may name ids, which the model needs to make its next call. */
  text: string;
  isError?: boolean;
  /** What the person reads in the chat, when it must differ from the model's text: the page's name, not its id. */
  shown?: string;
}

export interface ToolSpec {
  name: string;
  description: string;
  /** A JSON schema for the arguments. Kept small on purpose. */
  input: Record<string, unknown>;
}

const BOARD_KINDS: BoardKind[] = ['screen', 'slide', 'document', 'poster', 'social', 'free'];
const TOKEN_KINDS: Record<string, Token['kind']> = { colour: 'colour', color: 'colour', space: 'space', radius: 'radius', font: 'font', size: 'size', shadow: 'shadow' };
const MAX_CHANGES = 50;

const BASE_TOOL_SPECS: ToolSpec[] = [
  { name: 'read_outline', description: 'List the boards in the design: id, name, kind, size. Call this first.', input: { type: 'object', properties: {} } },
  { name: 'read_board', description: 'Read one board as compact HTML with an id on every element.', input: { type: 'object', properties: { board: { type: 'string' } }, required: ['board'] } },
  {
    name: 'write_board',
    description: 'Add one new board from HTML. Use only for a new screen, slide, page or picture.',
    input: { type: 'object', properties: { name: { type: 'string' }, kind: { type: 'string', enum: BOARD_KINDS }, width: { type: 'number' }, height: { type: 'number' }, html: { type: 'string' } }, required: ['name', 'kind', 'width', 'height', 'html'] },
  },
  {
    name: 'change_elements',
    description: 'Change elements on one board by id: text, style, attrs, insert, move or remove. Several changes apply together or not at all.',
    input: {
      type: 'object',
      properties: {
        board: { type: 'string' },
        changes: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              text: { type: 'string' },
              style: { type: 'object' },
              attrs: { type: 'object' },
              insert: { type: 'object', properties: { into: { type: 'string' }, before: { type: 'string' }, html: { type: 'string' } } },
              move: { type: 'object', properties: { into: { type: 'string' }, before: { type: 'string' } } },
              remove: { type: 'boolean' },
            },
            required: ['id'],
          },
        },
      },
      required: ['board', 'changes'],
    },
  },
  {
    name: 'set_tokens',
    description: 'Set design tokens, such as colour-accent or space-3, that elements refer to with var(--name).',
    input: { type: 'object', properties: { tokens: { type: 'object' } }, required: ['tokens'] },
  },
  {
    name: 'place_picture',
    description: 'Put a picture into an element: an existing asset id, or a prompt to make one.',
    input: { type: 'object', properties: { board: { type: 'string' }, id: { type: 'string' }, asset: { type: 'string' }, prompt: { type: 'string' }, alt: { type: 'string' }, confirm: { type: 'string', description: 'The job id from a paid offer, once the person has said yes.' } }, required: ['board', 'id'] },
  },
  { name: 'check_board', description: 'Check one board for faults (cut-off words, overlaps, low contrast, small type, dead links) and advice.', input: { type: 'object', properties: { board: { type: 'string' } }, required: ['board'] } },
  { name: 'hand_off_to_code', description: 'Stage a hand-off for the coding agent: the boards as HTML, tokens.css, pictures and a brief. It starts no run and writes into no project; the person sends it from the Hand off button.', input: { type: 'object', properties: { boards: { type: 'array', items: { type: 'string' } } } } },
];

/** Every tool the agent may call: the layout tools first, then the HTML tools kept for the cases no layout fits. */
export const TOOL_SPECS: ToolSpec[] = [...LAYOUT_TOOL_SPECS, ...BASE_TOOL_SPECS];

/** Runs one tool by name. Unknown names and bad arguments come back as readable errors, never exceptions. */
export async function runTool(name: string, input: Record<string, unknown>, port: ToolPort): Promise<ToolOutput> {
  try {
    switch (name) {
      case 'read_outline': return readOutline(port);
      case 'read_board': return readBoard(input, port);
      case 'write_board': return writeBoard(input, port);
      case 'change_elements': return changeElements(input, port);
      case 'set_tokens': return setTokens(input, port);
      case 'place_picture': return placePicture(input, port);
      case 'check_board': return checkBoard(input, port);
      case 'hand_off_to_code': return handOff(input, port);
      case 'plan_design': return planDesignTool(input, port);
      case 'fill_board': return fillBoardTool(input, port);
      case 'switch_layout': return switchLayoutTool(input, port);
      default: return { text: `There is no tool called ${name}. The tools are: ${TOOL_SPECS.map((t) => t.name).join(', ')}.`, isError: true };
    }
  } catch (err) {
    return { text: `The tool failed: ${err instanceof Error ? err.message : String(err)}. Try again with the same arguments once.`, isError: true };
  }
}

// --- reading ------------------------------------------------------------

function readOutline(port: ToolPort): ToolOutput {
  const d = port.read();
  const lines = [`Design "${d.title}": ${d.boards.length} board${d.boards.length === 1 ? '' : 's'}.`];
  for (const b of d.boards) lines.push(`${b.id} · ${b.name} · ${b.kind} ${b.w}×${b.h} · ${countElements(b.root)} elements`);
  return { text: lines.join('\n') };
}

function readBoard(input: Record<string, unknown>, port: ToolPort): ToolOutput {
  const d = port.read();
  const board = findBoard(d, text(input.board));
  if (!board) return notFoundBoard(d, text(input.board));
  return { text: port.boardHtml(d, board.id) };
}

// --- writing ------------------------------------------------------------

async function writeBoard(input: Record<string, unknown>, port: ToolPort): Promise<ToolOutput> {
  const d = port.read();
  const name = text(input.name).trim() || 'Untitled';
  const kind = text(input.kind) as BoardKind;
  if (!BOARD_KINDS.includes(kind)) return { text: `The kind "${kind}" is not one of ${BOARD_KINDS.join(', ')}. Pick one and write the board again.`, isError: true };
  const w = Number(input.width);
  const h = Number(input.height);
  if (!(w > 0 && h > 0 && w <= 10000 && h <= 10000)) return { text: 'The width and height must be numbers between 1 and 10000. Write the board again with real sizes.', isError: true };
  const raw = text(input.html);
  const marker = markerIn(raw);
  if (marker) return { text: `The board has "${marker}" in it. Boards never carry brackets, template tags or placeholder words. Leave out the element that needs that fact, or write plain sample words and set data-sample on the element. Write the board again.`, isError: true };
  // The page's own look is kept: its styles are resolved at the board's size before the board is read.
  const resolved = port.resolvePage ? await port.resolvePage(raw, { w, h }) : { html: raw, notes: [] as string[] };
  const parsed = port.parseBoardHtml(resolved.html);
  if (!parsed.ok) return { text: `The HTML could not be read: ${parsed.error}. Write the board again as plain HTML with elements, and no scripts.`, isError: true };
  const pictureNotes = [...fixPictures(parsed.root, d.assets), ...applyDefaults(parsed.root, d.tokens)];
  const x = d.boards.reduce((right, b) => Math.max(right, b.x + b.w), 0) + (d.boards.length ? 80 : 0);
  // The blank board a new design opens with is filled, not left empty beside the new one.
  const blank = blankBoardFor(d, name);
  const board: Board = { id: blank?.id ?? port.newId(), name, page: blank?.page ?? d.pages[0]?.id ?? 'p1', kind, x: blank?.x ?? x, y: blank?.y ?? 0, w, h, root: parsed.root };
  const put: DesignOp[] = blank ? [{ op: 'board.remove', board: blank.id }, { op: 'board.add', board, index: d.boards.indexOf(blank) }] : [{ op: 'board.add', board }];
  const res = port.apply(request(d, put, `Added ${name}`, port));
  if (!res.ok) return refused(res, board.id, 'The board was not added', board.name);
  const notes = [...resolved.notes.slice(0, 3), ...pictureNotes].map((n) => ` ${n}`).join('');
  return { text: `Added ${board.id} "${name}" as ${kind} ${w}×${h}.${leftOut(parsed.dropped)}${notes} Check it with check_board before you finish.`, shown: `Added "${name}" as ${kind} ${w}×${h}.` };
}

// --- changing -----------------------------------------------------------

function changeElements(input: Record<string, unknown>, port: ToolPort): ToolOutput {
  const d = port.read();
  const boardRef = text(input.board);
  const board = findBoard(d, boardRef);
  if (!board) return notFoundBoard(d, boardRef);
  const changes = Array.isArray(input.changes) ? (input.changes as Array<Record<string, unknown>>) : [];
  if (changes.length === 0) return { text: 'No changes were given. Send a list with an id and what to change on it.', isError: true };
  const stray = changes.map((c) => markerIn(text(c.text))).find((m) => m);
  if (stray) return { text: `A change has "${stray}" in its words. Boards never carry brackets, template tags or placeholder words. Use the real words, or plain sample words and set data-sample. Send the change again.`, isError: true };
  if (changes.length > MAX_CHANGES) return { text: `Send at most ${MAX_CHANGES} changes at a time; send the rest in another call.`, isError: true };

  const ops: DesignOp[] = [];
  const problems: string[] = [];
  const touched: string[] = [];
  const notes: string[] = [];
  for (const raw of changes) {
    const id = clean(text(raw.id));
    const found = findElement(board.root, id);
    if (!found) {
      problems.push(`No element ${id || '(no id)'} is on ${board.id}. Read the board again and use an id from it.`);
      continue;
    }
    // A team slide is drawn with "Name" where the person named nobody. A later edit must not fill in made-up people either.
    const person = text(raw.text ?? raw.words);
    if (person && port.given && isMadeUpPerson(found.el.name, person, port.given())) {
      problems.push(`The person did not give the name "${person}". Leave ${id} as "Name", for them to fill in.`);
      continue;
    }
    const made = opsFor(board.id, id, found, raw, d, port);
    if ('error' in made) {
      problems.push(made.error);
      continue;
    }
    notes.push(...made.notes);
    if (made.ops.length === 0) continue;
    ops.push(...made.ops);
    touched.push(id);
  }
  if (problems.length) return { text: problems.join('\n'), isError: true };
  if (ops.length === 0) {
    const why = notes.length ? ` ${notes.join(' ')}` : '';
    return { text: `Nothing to change: each change needs text, style, attrs, insert, move or remove.${why}`, isError: true };
  }

  const done = `Changed ${touched.length} element${touched.length === 1 ? '' : 's'} on ${board.name}`;
  const res = port.apply(request(d, ops, done, port));
  // An edit is where a made-up address or a "100 more orchards" slipped in after the boards were built. Said at once, it is put right now.
  const added = factsAdded(board, ops, port.given?.());
  if (added.length) notes.push(`Not in the person's words: ${added.join(', ')}. If you made ${added.length === 1 ? 'it' : 'them'} up, say it in words with no figure, name or address.`);
  const noted = notes.length ? ` ${notes.join(' ')}` : '';
  if (res.ok) return { text: `Changed ${touched.length} element${touched.length === 1 ? '' : 's'} on ${board.id}: ${touched.join(', ')}.${noted}`, shown: `${done}.` };
  if (res.why === 'stale') {
    const now = res.design;
    const states = res.touched.map((id) => port.elementHtml(now, board.id, id) ?? `${id}: gone from the board`);
    return {
      text: [`A person changed ${res.touched.join(', ')} since you read the board. Their present state:`, ...states, 'Read the board again and redo your change on the present state.'].join('\n'),
      isError: true,
    };
  }
  return refused(res, board.id, 'The change was not made', board.name);
}

/** The facts these changes put on a board that tells the reader something is true, when the person never gave them. */
function factsAdded(board: Board, ops: DesignOp[], given: string | undefined): string[] {
  if (given === undefined || !CLAIM_FAMILIES.has(findLayout(board.fill?.layout ?? '')?.family ?? '')) return [];
  const words = ops.flatMap((op) => (op.op === 'text' ? [op.text] : op.op === 'insert' ? [...walkVisible(op.element)].map((visit) => directTextOf(visit.el)) : []));
  return factsNotGiven({ words }, given).slice(0, 6);
}

/** Turns one change into operations. Where an element goes is counted without the element itself, so a move inside its own parent lands where the words say. */
function opsFor(boardId: string, id: string, found: Found, raw: Record<string, unknown>, d: Design, port: ToolPort): { ops: DesignOp[]; notes: string[] } | { error: string } {
  const ops: DesignOp[] = [];
  const notes: string[] = [];
  const words = raw.text ?? raw.words;
  if (typeof words === 'string') ops.push({ op: 'text', board: boardId, id, text: words });
  const style = raw.style ?? raw.css;
  if (style && typeof style === 'object') {
    const tidy = tidyStyles(style as Record<string, unknown>);
    notes.push(...tidy.notes.map((n) => `${id}: ${n}`));
    if (Object.keys(tidy.set).length) ops.push({ op: 'style', board: boardId, id, set: tidy.set });
  }
  if (raw.attrs && typeof raw.attrs === 'object') ops.push({ op: 'attrs', board: boardId, id, set: stringMap(raw.attrs) });
  if (raw.remove === true) ops.push({ op: 'remove', board: boardId, id });
  const move = raw.move && typeof raw.move === 'object' ? (raw.move as Record<string, unknown>) : undefined;
  if (move) {
    const parent = clean(text(move.into)) || found.parent?.id;
    if (!parent) return { error: `Element ${id} has no parent to move it into. Give move.into.` };
    const index = indexBefore(findChildren(d, boardId, parent), clean(text(move.before)), id);
    ops.push({ op: 'move', board: boardId, id, at: index === undefined ? { parent } : { parent, index } });
  }
  const insert = raw.insert && typeof raw.insert === 'object' ? (raw.insert as Record<string, unknown>) : undefined;
  if (insert) {
    const parsed = port.parseFragment(text(insert.html));
    if (!parsed.ok) return { error: `The HTML to insert could not be read: ${parsed.error}. Send plain HTML elements, and no scripts.` };
    const parent = clean(text(insert.into)) || id;
    const index = indexBefore(findChildren(d, boardId, parent), clean(text(insert.before)));
    ops.push({ op: 'insert', board: boardId, at: index === undefined ? { parent } : { parent, index }, element: parsed.element });
  }
  if (ops.length === 0 && notes.length) return { ops, notes };
  if (ops.length === 0) return { error: `Element ${id}: the change names nothing to do. Give text, style, attrs, insert, move or remove.` };
  return { ops, notes };
}

function setTokens(input: Record<string, unknown>, port: ToolPort): ToolOutput {
  const d = port.read();
  const entries = Object.entries(input.tokens && typeof input.tokens === 'object' ? (input.tokens as Record<string, unknown>) : {});
  if (entries.length === 0) return { text: 'No tokens were given. Send a map of name to value, such as {"colour-accent": "#2255cc"}.', isError: true };
  const ops: DesignOp[] = [];
  for (const [rawName, value] of entries) {
    const name = rawName.replace(/^-+/, '').trim();
    if (!/^[a-z0-9][a-z0-9-]*$/i.test(name)) return { text: `The token name "${rawName}" must use letters, digits and dashes, such as colour-accent.`, isError: true };
    const kind = TOKEN_KINDS[name.split('-')[0] ?? ''] ?? 'other';
    ops.push({ op: 'token.put', token: { name, value: String(value), kind } });
  }
  const res = port.apply(request(d, ops, 'Set tokens', port));
  if (!res.ok) return refused(res, '', 'The tokens were not set');
  return { text: `Set ${ops.length} token${ops.length === 1 ? '' : 's'}: ${entries.map(([n]) => n.replace(/^-+/, '')).join(', ')}.` };
}

async function placePicture(input: Record<string, unknown>, port: ToolPort): Promise<ToolOutput> {
  const d = port.read();
  const boardRef = text(input.board);
  const board = findBoard(d, boardRef);
  if (!board) return notFoundBoard(d, boardRef);
  const id = clean(text(input.id));
  if (!findElement(board.root, id)) {
    // Guessing an id is the usual slip, so the reply names the places there are, or says there is none, and no further call is spent looking.
    const places = [...walkVisible(board.root)].filter((visit) => visit.el.tag === 'img').map((visit) => visit.el.id);
    const next = places.length ? `Its picture place${places.length === 1 ? ' is' : 's are'} ${places.slice(0, 8).join(', ')}.` : 'It has no place for a picture. If the person asked for one, insert an img with change_elements; otherwise leave the board as it is.';
    return { text: `No element ${id || '(no id)'} is on ${board.id}. ${next}`, isError: true };
  }
  let assetId = clean(text(input.asset));
  if (assetId) {
    if (!d.assets[assetId]) return { text: `No picture ${assetId} is in the design. Use an id from the assets, or give a prompt to make one.`, isError: true };
  } else if (text(input.prompt).trim()) {
    if (!port.makePicture) return { text: 'Making pictures is not available right now. Leave the place empty and say so in your reply.', isError: true };
    const confirm = clean(text(input.confirm));
    const made = await port.makePicture(text(input.prompt), confirm || undefined);
    if ('offer' in made) {
      return { text: `That picture uses ${made.offer.model}, a paid model: ${made.offer.price}. Nothing was made or charged yet. Tell the person the price and ask if they say yes. If they say yes, call place_picture again with the same board, element and prompt, and confirm "${made.offer.jobId}". Do not place anything else meanwhile.` };
    }
    if ('error' in made) return { text: `The picture was not made: ${made.error}. Leave the place empty and say so in your reply.`, isError: true };
    assetId = made.assetId;
  } else {
    return { text: 'Give an asset id or a prompt for the picture.', isError: true };
  }
  const set: Record<string, string> = { src: `asset:${assetId}` };
  const alt = text(input.alt).trim();
  if (alt) set.alt = alt;
  const res = port.apply(request(d, [{ op: 'attrs', board: board.id, id, set }], `Put a picture on ${board.name}`, port));
  if (!res.ok) return refused(res, board.id, 'The picture was not placed', board.name);
  return { text: `Put picture ${assetId} into ${id} on ${board.id}.`, shown: `Put a picture on ${board.name}.` };
}

// --- checking -----------------------------------------------------------

async function checkBoard(input: Record<string, unknown>, port: ToolPort): Promise<ToolOutput> {
  const d = port.read();
  const boardRef = text(input.board);
  const board = findBoard(d, boardRef);
  if (!board) return notFoundBoard(d, boardRef);
  const measured = await port.measure(d, board.id);
  const findings = checkDesign({ design: d, measured: measured ? [measured] : [] }).filter((f) => f.board === board.id);
  if (findings.length === 0) {
    return { text: measured ? `No faults on ${board.id}.` : `No faults on ${board.id}. The box checks were skipped: the board has not been drawn yet.` };
  }
  const lines = findings.slice(0, 25).map((f) => `${f.level} ${f.rule} ${f.element ?? '-'}: ${f.text}`);
  if (findings.length > 25) lines.push(`…and ${findings.length - 25} more.`);
  return { text: lines.join('\n') };
}

// --- helpers ------------------------------------------------------------

interface Found {
  el: DesignElement;
  parent?: DesignElement;
}

function text(v: unknown): string {
  return typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '';
}

/** Forgiving ids: a leading hash and spaces are dropped. */
function clean(id: string): string {
  return id.trim().replace(/^#/, '').trim();
}

function stringMap(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (v && typeof v === 'object') for (const [k, val] of Object.entries(v)) out[k] = String(val);
  return out;
}

function findBoard(d: Design, ref: string): Board | undefined {
  const key = clean(ref).toLowerCase();
  return d.boards.find((b) => b.id.toLowerCase() === key) ?? d.boards.find((b) => b.name.toLowerCase() === key)
    // "id · name", as the outline prints it.
    ?? d.boards.find((b) => key.startsWith(`${b.id.toLowerCase()} `));
}

function notFoundBoard(d: Design, ref: string): ToolOutput {
  const boards = d.boards.map((b) => `${b.id} (${b.name})`).join(', ') || 'none';
  return { text: `No board "${ref}". The boards are: ${boards}.`, isError: true };
}

function findElement(root: DesignElement, id: string, parent?: DesignElement): Found | undefined {
  if (!id) return undefined;
  if (root.id === id) return { el: root, parent };
  for (const child of root.children) {
    if (!('tag' in child)) continue;
    const hit = findElement(child, id, root);
    if (hit) return hit;
  }
  return undefined;
}

function findChildren(d: Design, boardId: string, parentId: string): DesignNode[] {
  const board = d.boards.find((b) => b.id === boardId);
  if (!board) return [];
  return findElement(board.root, parentId)?.el.children ?? [];
}

/** Position of the child named `before` in its parent's children, not counting `moving`. Undefined means the end. */
function indexBefore(children: DesignNode[], before: string, moving?: string): number | undefined {
  if (!before) return undefined;
  const remaining = children.filter((c) => !('tag' in c) || c.id !== moving);
  const at = remaining.findIndex((c) => 'tag' in c && c.id === before);
  return at === -1 ? undefined : at;
}

function leftOut(dropped: Dropped[] | undefined): string {
  if (!dropped || dropped.length === 0) return '';
  return ` Left out: ${dropped.map((d) => d.what).join(', ')}.`;
}

function countElements(el: DesignElement): number {
  return 1 + el.children.reduce((n, c) => n + ('tag' in c ? countElements(c) : 0), 0);
}

function request(d: Design, ops: DesignOp[], label: string, port: ToolPort): ChangeRequest {
  return { base: d.revision, by: 'agent', ops, label, requestId: port.newId() };
}

function refused(res: Exclude<ChangeResult, { ok: true }>, boardId: string, lead: string, boardName = boardId): ToolOutput {
  if (res.why === 'stale') return { text: `${lead}: the design changed since you read it. Read the board again and redo the change.`, isError: true };
  const reason = res.why === 'gone' ? 'something it names is gone' : res.why === 'locked' ? 'something it names is locked' : res.detail || 'the change is not valid';
  return {
    text: `${lead}: ${reason}${boardId ? ` on ${boardId}` : ''}. Read the board again and try once more.`,
    isError: true,
    shown: `${lead}: ${reason}${boardId ? ` on ${boardName}` : ''}.`,
  };
}

async function handOff(input: Record<string, unknown>, port: ToolPort): Promise<ToolOutput> {
  if (!port.handoff) return { text: 'Handing off to Code is not available right now. Say so in your reply.', isError: true };
  const boards = Array.isArray(input.boards) ? input.boards.filter((b): b is string => typeof b === 'string').slice(0, 50) : undefined;
  const made = await port.handoff(boards);
  if ('error' in made) return { text: `The hand-off was not made: ${made.error}`, isError: true };
  return { text: `Staged the hand-off ${made.stamp} with ${made.files.length} files: ${made.files.join(', ')}. Nothing was sent to a project; the person sends it from the Hand off button.` };
}
