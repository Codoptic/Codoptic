/**
 * The tools' port over the real core: HTML through `readHtml` and `writeHtml`, and the design, changes and preview through
 * the store the route passes in. The adapter adds no rules of its own; a change is still decided by the core's `apply`.
 */
import { resolvePage } from '../import/resolve';
import { HtmlError, readHtml, writeHtml } from '../html';
import type { BoardBoxes, ChangeRequest, ChangeResult, Design, DesignElement } from '../types';
import type { ToolPort } from './tools';

/** What the route provides from the store and the preview. Anything not given is absent, and the tools say so. */
export interface StorePorts {
  read(): Design;
  apply(req: ChangeRequest): ChangeResult;
  measure?: (design: Design, boardId: string) => BoardBoxes | undefined | Promise<BoardBoxes | undefined>;
  makePicture?: ToolPort['makePicture'];
  handoff?: ToolPort['handoff'];
}

export function createToolPort(store: StorePorts): ToolPort {
  return {
    read: () => store.read(),
    apply: (req) => store.apply(req),
    boardHtml: (d, boardId) => {
      const board = d.boards.find((b) => b.id === boardId);
      return board ? writeHtml(board.root) : '';
    },
    elementHtml: (d, boardId, id) => {
      const board = d.boards.find((b) => b.id === boardId);
      const node = board ? findElement(board.root, id) : undefined;
      return node ? writeHtml(node) : undefined;
    },
    resolvePage: (html, size) => resolvePage(html, size),
    parseBoardHtml: (html) => {
      const read = readSafely(html);
      if (!read.ok) return read;
      return { ok: true, root: read.root, dropped: read.dropped };
    },
    parseFragment: (html) => {
      const read = readSafely(html);
      if (!read.ok) return read;
      return { ok: true, element: read.root, dropped: read.dropped };
    },
    measure: (d, boardId) => store.measure?.(d, boardId),
    newId: nextId,
    makePicture: store.makePicture,
    handoff: store.handoff,
  };
}

let idCount = 0;

/** An id not used before in this process: a clock, a counter and a random tail. */
function nextId(): string {
  idCount += 1;
  return `${Date.now().toString(36)}${idCount.toString(36)}${Math.random().toString(36).slice(2, 5)}`;
}

function readSafely(html: string): { ok: true; root: DesignElement; dropped: Array<{ what: string; reason: string }> } | { ok: false; error: string } {
  if (html.trim() === '') return { ok: false, error: 'the HTML is empty' };
  try {
    const result = readHtml(html);
    return { ok: true, root: result.root, dropped: result.dropped };
  } catch (err) {
    if (err instanceof HtmlError) return { ok: false, error: err.message };
    throw err;
  }
}

function findElement(root: DesignElement, id: string): DesignElement | undefined {
  if (root.id === id) return root;
  for (const child of root.children) {
    if (!('tag' in child)) continue;
    const hit = findElement(child, id);
    if (hit) return hit;
  }
  return undefined;
}
