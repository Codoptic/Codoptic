/**
 * Measures a board before it is added: the filled layout is drawn in the headless browser, at its own size and with the design's
 * tokens, and every text element whose words need more room than its box is returned. The layout library steps the type down
 * for those elements, so a board is never added with words cut off. Only text elements are measured.
 */
import type { Browser } from 'playwright';
import { closeBrowser, drawBoard, openBrowser } from '../look/draw';
import type { Overflow } from '../layouts/fill';
import type { FillOk } from '../layouts/types';
import type { Board, BoardBoxes, Design, DesignElement, DesignNode } from '../types';

/** The same slack the design check allows before it calls a box too small. */
const TOLERANCE = 2;
const MEASURE_ID = 'measure-fill';

let shared: Promise<Browser> | undefined;
function browser(): Promise<Browser> {
  shared ??= openBrowser();
  return shared;
}

/**
 * The measured boxes of one board as it is now, drawn in the shared browser. Undefined when it cannot be drawn, so the check
 * says the box checks were skipped rather than failing the turn.
 */
export async function measureBoardBoxes(design: Design, boardId: string): Promise<BoardBoxes | undefined> {
  try {
    return (await drawBoard(design, boardId, { browser: await browser() })).boxes;
  } catch {
    return undefined;
  }
}

/** Closes the shared browser, for tests and shutdown. */
export async function closeMeasure(): Promise<void> {
  const b = shared;
  shared = undefined;
  if (b) await closeBrowser(await b);
}

/** Ids of the elements that hold words of their own. */
function textElementIds(el: DesignElement, out = new Set<string>()): Set<string> {
  if (el.children.some((c: DesignNode) => !('tag' in c))) out.add(el.id);
  for (const c of el.children) if ('tag' in c) textElementIds(c, out);
  return out;
}

/** The text elements of a filled board whose words do not fit their boxes, with what they need and what they have. */
export async function measureFilled(design: Design, filled: FillOk): Promise<Overflow[]> {
  const board: Board = {
    id: MEASURE_ID,
    name: 'Measure',
    page: design.pages[0]?.id ?? 'p1',
    kind: filled.kind,
    x: 0,
    y: 0,
    w: filled.w,
    h: filled.h,
    ...(filled.fluid ? { fluid: true } : {}),
    root: filled.root,
  };
  const tokens = [...design.tokens.filter((t) => !filled.tokens.some((f) => f.name === t.name)), ...filled.tokens.map((t) => ({ name: t.name, value: t.value, kind: t.kind }))];
  const trial: Design = { ...design, boards: [board], tokens };
  const drawn = await drawBoard(trial, MEASURE_ID, { browser: await browser() });
  const text = textElementIds(filled.root);
  const out: Overflow[] = [];
  for (const [id, box] of Object.entries(drawn.boxes.boxes)) {
    if (!text.has(id)) continue;
    if (box.scrollW > box.w + TOLERANCE) out.push({ id, need: Math.round(box.scrollW), room: Math.round(box.w) });
    else if (!filled.fluid && box.scrollH > box.h + TOLERANCE) out.push({ id, need: Math.round(box.scrollH), room: Math.round(box.h) });
  }
  return out;
}
