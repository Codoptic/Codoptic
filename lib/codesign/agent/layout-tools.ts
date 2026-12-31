/**
 * The layout tools: plan a design, fill one board, and switch a board's layout while keeping its words. A layout board is
 * drawn from the library's named slots, so a small model writes words and numbers and never HTML. Errors name the field to
 * change, and only that board is sent again.
 */
import { CLAIM_FAMILIES, onlyGivenPeople } from './figures';
import { fromJsonText } from '../layouts/forgive';
import { choose, findLayout, layoutIds, sizeFromWords, toolLines } from '../layouts';
import { layoutWithoutPicture, pictureAvailable, standInNote } from '../layouts/pictureless';
import type { BriefFacts, FillOk, Family, SizeKey } from '../layouts';
import type { Board, ChangeRequest, Design, DesignOp, Token } from '../types';
import { boardFromFill, contentOfBoard, fillBoardContent, remapContent } from './fill';
import { checkPlan, PLAN_KINDS, PLAN_MOODS, MAX_PLAN_BOARDS } from './plan';
import { mapSlotNames } from './slot-names';
import type { ToolOutput, ToolPort, ToolSpec } from './tools';

const sizeNames = ['slide', 'page', 'page-landscape', 'poster', 'square', 'story', 'wide', 'phone', 'web', 'screen'];

export const LAYOUT_TOOL_SPECS: ToolSpec[] = [
  {
    name: 'plan_design',
    description: [
      'Plan a whole new design before any board is drawn: kind, title, and for each board a name, a purpose (its one message) and a layout id from this list. Each topic the person lists gets its own board; a cover only if room is left. Leave out layout to let the library choose. Sizes of one thing share campaign and words. Use fill_board for one more board in a design that exists.',
      'Layouts:',
      ...toolLines(),
    ].join('\n'),
    input: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: [...PLAN_KINDS] },
        title: { type: 'string' },
        topics: { type: 'array', items: { type: 'string' }, description: 'What the person said to cover, each in their own words. [] when they gave no list.' },
        audience: { type: 'string' },
        mood: { type: 'string', enum: PLAN_MOODS },
        theme: { type: 'string' },
        words: { type: 'object', properties: { headline: { type: 'string' }, body: { type: 'string' }, button: { type: 'string' } } },
        boards: {
          type: 'array',
          maxItems: MAX_PLAN_BOARDS,
          items: {
            type: 'object',
            properties: { name: { type: 'string' }, purpose: { type: 'string' }, layout: { type: 'string' }, size: { type: 'string', enum: sizeNames }, campaign: { type: 'string' } },
            required: ['name', 'purpose'],
          },
        },
      },
      required: ['kind', 'title', 'topics', 'boards'],
    },
  },
  {
    name: 'fill_board',
    description: 'Add one board from a layout, filled with words. content keys are slot names: a text slot is a string; a list is an array of strings; a figure is an array of {value, label}; a chart is {kind: bars|line|donut, labels, values}; a table is {columns, rows}; a picture is {asset, alt} with an asset id already in the design. Leave out an optional slot. If a required slot has no fact in the brief, write plain sample words and name that slot in samples. An error names the slot to change: send that board again with only that change.',
    input: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        layout: { type: 'string' },
        theme: { type: 'string' },
        size: { type: 'string', enum: sizeNames },
        content: { type: 'object' },
        samples: { type: 'array', items: { type: 'string' } },
      },
      required: ['layout', 'content'],
    },
  },
  {
    name: 'switch_layout',
    description: 'Change one board to another layout and keep its words, including any the person edited by hand. Give theme to change the look: a theme change applies to every board in the design. Use it when the person asks for another layout or look.',
    input: {
      type: 'object',
      properties: { board: { type: 'string' }, layout: { type: 'string' }, theme: { type: 'string' }, size: { type: 'string', enum: sizeNames } },
      required: ['board'],
    },
  },
];

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const err = (message: string): ToolOutput => ({ text: message, isError: true });

function kindOf(family: Family): BriefFacts['kind'] {
  return family === 'slide' ? 'deck' : family;
}

/** The design's own theme when it has one; otherwise the library's choice for the layout's family. */
function themeFor(explicit: string, d: Design, family: Family | undefined): string {
  if (explicit) return explicit;
  const existing = d.boards.find((b) => b.fill)?.fill?.theme;
  if (existing) return existing;
  return choose({ kind: kindOf(family ?? 'slide') }).theme;
}

/** Design tokens a filled board needs. A token that already holds another value would change every board, so it is reported. */
function tokenOps(d: Design, wanted: FillOk['tokens'], allowChange: boolean): { ops: DesignOp[]; clash?: string } {
  const ops: DesignOp[] = [];
  for (const t of wanted) {
    const have: Token | undefined = d.tokens.find((x) => x.name === t.name);
    if (have && have.value === t.value) continue;
    if (have && !allowChange) return { ops: [], clash: t.name };
    ops.push({ op: 'token.put', token: { name: t.name, value: t.value, kind: t.kind } });
  }
  return { ops };
}

function nextX(d: Design): number {
  return d.boards.reduce((right, b) => Math.max(right, b.x + b.w), 0) + (d.boards.length ? 80 : 0);
}

function findBoard(d: Design, ref: string): Board | undefined {
  const key = ref.replace(/^#/, '').trim().toLowerCase();
  return d.boards.find((b) => b.id.toLowerCase() === key) ?? d.boards.find((b) => b.name.toLowerCase() === key)
    // "id · name", as the outline prints it.
    ?? d.boards.find((b) => key.startsWith(`${b.id.toLowerCase()} `));
}

/**
 * A picture slot that names a picture the design does not hold is left out of the board, so no broken image is drawn. Returns
 * the slots left out and the content without them. The reply names each one.
 */
function withoutMissingPictures(d: Design, content: Record<string, unknown>): { content: Record<string, unknown>; left: string[] } {
  const out: Record<string, unknown> = { ...content };
  const left: string[] = [];
  for (const [name, value] of Object.entries(content)) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || !('asset' in value)) continue;
    const asset = String((value as { asset: unknown }).asset);
    if (d.assets[asset]) continue;
    delete out[name];
    left.push(`${asset} is not in the design, so ${name} is left out`);
  }
  return { content: out, left };
}

/** A board with nothing on it yet, as a new design opens with. */
export function isBlankBoard(b: Board): boolean {
  return b.root.children.length === 0;
}

/**
 * The blank board a new board goes on: the one it is named after, or the only board of the design. A new design opens with a
 * blank "Poster 1"; a plan that used the same name was refused, and any other name left the blank one beside it (31 Dec 2026).
 */
export function blankBoardFor(d: Design, name: string): Board | undefined {
  const same = d.boards.find((b) => b.name.trim().toLowerCase() === name.trim().toLowerCase());
  if (same) return isBlankBoard(same) ? same : undefined;
  return d.boards.length === 1 && isBlankBoard(d.boards[0]!) ? d.boards[0] : undefined;
}

/**
 * `place` fixes where the board goes on the canvas; a builder uses it to keep the planned order when boards finish out of order.
 * `place.onto` is the blank board it fills. A builder chooses it for one board, so two writers never fill the same one.
 */
export async function fillBoardTool(sent: Record<string, unknown>, port: ToolPort, d: Design = port.read(), place?: { x: number; onto?: string }): Promise<ToolOutput> {
  const input: Record<string, unknown> = { ...sent, content: fromJsonText(sent.content) };
  // A picture layout with no picture in the design and none that can be made is drawn as its stand-in.
  let stood = layoutWithoutPicture(text(input.layout), pictureAvailable(d.assets, !!port.makePicture));
  const layoutId = stood.id;
  let layout = findLayout(layoutId);
  if (!layout) return err(`There is no layout "${layoutId}". Use one of: ${layoutIds().join(', ')}.`);
  // A board the design already has is changed with change_elements or switch_layout, never added again.
  const wanted = text(input.name) || layout.id;
  const twin = d.boards.find((b) => b.name.trim().toLowerCase() === wanted.trim().toLowerCase());
  const onto = place ? d.boards.find((b) => b.id === place.onto && isBlankBoard(b)) : blankBoardFor(d, wanted);
  if (twin && twin !== onto) return err(`The design already has a board named "${twin.name}" (${twin.id}). Change that board with change_elements or switch_layout, or give the new board a different name.`);
  if (!input.content || typeof input.content !== 'object' || Array.isArray(input.content)) {
    return err(`content must be an object that maps slot names to words, numbers or pictures. The slots of ${layout.id} are in its description. Send the board again.`);
  }
  // A slot name the layout does not have is mapped to its one free slot, or left out with a note. Never refused for its name.
  const names = mapSlotNames(layout, input.content as Record<string, unknown>);
  const picked = withoutMissingPictures(d, names.content);
  // One more board asked for by itself gets the same care as a planned one: people the person did not name are left to fill in.
  let content = port.given && CLAIM_FAMILIES.has(layout.family) ? onlyGivenPeople(picked.content, port.given()) : picked.content;
  // A picture could be made, but none was: the board is drawn as its stand-in, never as an empty field where the picture goes.
  const bare = layoutWithoutPicture(layout.id, layout.slots.some((slot) => slot.kind === 'picture' && content[slot.name] !== undefined));
  const plain = bare.from ? findLayout(bare.id) : undefined;
  if (plain) {
    const moved = remapContent(content, layout, plain);
    if (!moved.left.length) {
      stood = bare;
      content = moved.content;
      layout = plain;
    }
  }
  const theme = themeFor(text(input.theme), d, layout.family);
  // A size named in the words ("LinkedIn banner") decides the size when the call gives none, if the layout comes in it.
  const named = text(input.size) || sizeFromWords(wanted);
  const size = (named && layout.sizes.includes(named as SizeKey) ? named : undefined) as SizeKey | undefined;
  const filled = await fillBoardContent({ layout: layout.id, theme, size, content }, port.measureFilled ? (f) => port.measureFilled!(f) : undefined);
  if (!filled.ok) return err(`${filled.errors.join('\n')}\nSend this board again with only those slots changed.`);
  // A design with no boards has only its starting tokens, so its first board sets the look. After that a clash is refused.
  // So does the one that fills the only, blank board: a blank page has no look to keep.
  const tokens = tokenOps(d, filled.tokens, d.boards.every(isBlankBoard));
  if (tokens.clash) return err(`This design already has another look (token ${tokens.clash} differs). Use the theme ${d.boards.find((b) => b.fill)?.fill?.theme ?? 'the design uses'}, or change the look of every board with switch_layout and a theme.`);
  const name = text(input.name) || layout.id;
  const id = onto?.id ?? port.newId();
  const samples = Array.isArray(input.samples) ? input.samples.filter((s): s is string => typeof s === 'string' && s in content) : undefined;
  const board = boardFromFill(filled, { id, name, page: onto?.page ?? d.pages[0]?.id ?? 'p1', x: place?.x ?? onto?.x ?? nextX(d), y: onto?.y ?? 0, record: { layout: filled.layout, theme: filled.theme, size: filled.size, content, ...(samples?.length ? { samples } : {}) } });
  const put: DesignOp[] = onto ? [{ op: 'board.remove', board: onto.id }, { op: 'board.add', board, index: d.boards.indexOf(onto) }] : [{ op: 'board.add', board }];
  const res = port.apply(request(d, [...tokens.ops, ...put], `Added ${name}`, port));
  if (!res.ok) return err(`The board was not added: ${res.why === 'stale' ? 'the design changed while it was drawn' : res.detail ?? res.why}. Send it again.`);
  await port.publish?.();
  const left = filled.omitted.length ? ` Left out: ${filled.omitted.join(', ')}.` : '';
  const pictureNote = picked.left.length ? ` Left out the picture: ${picked.left.join('; ')}.` : '';
  const slotNote = names.notes.length ? ` ${names.notes.join(' ')}` : '';
  const sampleNote = samples?.length ? ` Sample words in: ${samples.join(', ')}.` : '';
  const standNote = stood.from ? ` ${standInNote(stood)}` : '';
  return { text: `Added ${id} "${name}" as ${filled.kind} ${filled.w}×${filled.h} with ${layout.id}.${standNote}${left}${pictureNote}${sampleNote}${slotNote}` };
}

export async function switchLayoutTool(input: Record<string, unknown>, port: ToolPort, d: Design = port.read()): Promise<ToolOutput> {
  const ref = text(input.board);
  const board = findBoard(d, ref);
  if (!board) return err(`No board "${ref}". The boards are: ${d.boards.map((b) => `${b.id} (${b.name})`).join(', ') || 'none'}.`);
  const kept = contentOfBoard(board);
  if (!kept) return err(`Board ${board.id} was not made from a layout, so its words cannot be moved. Change it with change_elements, or add a new board with fill_board.`);
  const layoutId = text(input.layout) || kept.layout;
  const layout = findLayout(layoutId);
  if (!layout) return err(`There is no layout "${layoutId}". Use one of the layouts in plan_design's description.`);
  const theme = text(input.theme) || kept.theme;
  const size = (text(input.size) || undefined) as SizeKey | undefined;
  const from = findLayout(kept.layout);
  const remapped = from ? remapContent(kept.content, from, layout) : { content: kept.content, moved: [] as string[], left: [] as string[] };
  const filled = await fillBoardContent({ layout: layout.id, theme, size, content: remapped.content }, port.measureFilled ? (f) => port.measureFilled!(f) : undefined);
  if (!filled.ok) return err(`${board.id} is unchanged. ${filled.errors.join('\n')}`);
  const look = theme !== kept.theme;
  const tokens = tokenOps(d, filled.tokens, look);
  const idx = d.boards.indexOf(board);
  const moved = boardFromFill(filled, { id: board.id, name: board.name, page: board.page, x: board.x, y: board.y, record: { layout: filled.layout, theme: filled.theme, size: filled.size, content: remapped.content } });
  const res = port.apply(request(d, [...tokens.ops, { op: 'board.remove', board: board.id }, { op: 'board.add', board: moved, index: idx }], `Changed the layout of ${board.name}`, port));
  if (!res.ok) return err(`${board.id} is unchanged: ${res.why === 'stale' ? 'the design changed while it was drawn' : res.detail ?? res.why}. Read the board and try once more.`);
  await port.publish?.();
  const movedText = remapped.moved.length ? ` Moved ${remapped.moved.join(', ')}.` : '';
  const left = remapped.left.length ? ` Left out: ${remapped.left.join(', ')}.` : '';
  return { text: `Switched ${board.id} to ${layout.id}.${movedText}${left}${look ? ` The look changed on every board to ${theme}.` : ''}` };
}

export async function planDesignTool(input: Record<string, unknown>, port: ToolPort): Promise<ToolOutput> {
  const checked = checkPlan(input, { hasPicture: pictureAvailable(port.read().assets, !!port.makePicture), given: port.given?.() });
  if (!checked.ok) return err(`${checked.errors.join('\n')}\nSend the whole plan again with those fields changed.`);
  if (!port.buildPlan) return err('Building a plan is not available right now. Say so in your reply.');
  const summary = await port.buildPlan(checked.plan);
  // A plan none of whose boards was drawn did not work, so it is not shown as done.
  return { text: [summary, ...checked.notes].join('\n'), ...(/^Built 0 of /.test(summary) ? { isError: true } : {}) };
}

function request(d: Design, ops: DesignOp[], label: string, port: ToolPort): ChangeRequest {
  return { base: d.revision, by: 'agent', ops, label, requestId: port.newId() };
}
