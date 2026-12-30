/**
 * The Layers panel's rules, as pure functions: the rows of the tree, what each one is called, and the operations that move
 * elements. A move is a list of `move` operations worked out one at a time on a copy, so a multi-element move lands in order.
 */
import { applyOps } from '@/lib/codesign/ops';
import { directTextOf } from '@/lib/codesign/checks/context';
import type { Design, DesignElement, DesignOp } from '@/lib/codesign/types';

export interface LayerRow {
  id: string;
  depth: number;
  name: string;
  tag: DesignElement['tag'];
  hidden: boolean;
  locked: boolean;
  hasChildren: boolean;
  /** The element's parent, or null for the board frame. */
  parent: string | null;
  /** Position among its siblings. */
  index: number;
}

const BOX_NAMES: Partial<Record<DesignElement['tag'], string>> = {
  img: 'Picture', video: 'Video', svg: 'Icon', picture: 'Picture',
  h1: 'Heading', h2: 'Heading', h3: 'Heading', h4: 'Heading', h5: 'Heading', h6: 'Heading',
  p: 'Text', span: 'Text', a: 'Link', button: 'Button', input: 'Field', textarea: 'Field', select: 'Field',
  section: 'Section', header: 'Header', footer: 'Footer', nav: 'Navigation', main: 'Main', article: 'Article', aside: 'Aside',
  ul: 'List', ol: 'List', li: 'Item', table: 'Table', form: 'Form', figure: 'Figure',
};

/** What a person calls an element: its name, else its words, else what kind of box it is. */
export function layerName(el: DesignElement): string {
  if (el.name) return el.name;
  const words = directTextOf(el);
  if (words) return words.length > 40 ? `${words.slice(0, 39)}…` : words;
  if (el.style.display === 'flex' || el.style.display === 'inline-flex') {
    if (el.style['flex-direction'] === 'column') return 'Column';
    return 'Row';
  }
  if (el.style.display === 'grid' || el.style.display === 'inline-grid') return 'Grid';
  return BOX_NAMES[el.tag] ?? 'Box';
}

/** Every element of the tree as a row, in order. Children of a closed element are left out. */
export function flattenLayers(root: DesignElement, boardName: string, closed: ReadonlySet<string>): LayerRow[] {
  const rows: LayerRow[] = [];
  const walk = (el: DesignElement, depth: number, parent: string | null, index: number) => {
    const kids = el.children.filter((c): c is DesignElement => 'tag' in c);
    rows.push({
      id: el.id,
      depth,
      name: parent === null && !el.name ? boardName : layerName(el),
      tag: el.tag,
      hidden: Boolean(el.hidden),
      locked: Boolean(el.locked),
      hasChildren: kids.length > 0,
      parent,
      index,
    });
    if (closed.has(el.id)) return;
    let i = 0;
    for (const child of el.children) {
      if ('tag' in child) walk(child, depth + 1, el.id, i++);
    }
  };
  walk(root, 0, null, 0);
  return rows;
}

/** True when `id` is `ancestor` or sits anywhere inside it. */
export function isInside(root: DesignElement, ancestor: string, id: string): boolean {
  const walk = (el: DesignElement, inside: boolean): boolean => {
    const here = inside || el.id === ancestor;
    if (here && el.id === id) return true;
    return el.children.some((c) => 'tag' in c && walk(c, here));
  };
  return walk(root, false);
}

function findNode(root: DesignElement, id: string): { el: DesignElement; parent: DesignElement | null } | null {
  if (root.id === id) return { el: root, parent: null };
  for (const child of root.children) {
    if (!('tag' in child)) continue;
    if (child.id === id) return { el: child, parent: root };
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

export type MoveTarget = { id: string; mode: 'before' | 'after' | 'inside' };
export type MoveOutcome = { ok: true; ops: DesignOp[] } | { ok: false; detail: string };

/**
 * Moves elements to a place: before or after a sibling, or inside a container (at its end). Each element is worked out on the
 * result of the one before it, so several land in the order they were given. Locked elements are refused by the operations.
 */
export function moveOps(design: Design, boardId: string, ids: string[], target: MoveTarget): MoveOutcome {
  const board = design.boards.find((b) => b.id === boardId);
  if (!board) return { ok: false, detail: 'That board is gone.' };
  const ops: DesignOp[] = [];
  let working: Design = design;
  for (const id of ids) {
    if (id === board.root.id) return { ok: false, detail: 'The board frame cannot be moved. Move the board instead.' };
    const current = working.boards.find((b) => b.id === boardId)!;
    if (isInside(current.root, id, target.id)) return { ok: false, detail: 'An element cannot go inside itself.' };
    const op: DesignOp = target.mode === 'inside'
      ? { op: 'move', board: boardId, id, at: { parent: target.id } }
      : (() => {
          const hit = findNode(current.root, target.id);
          if (!hit?.parent) return null;
          const siblings = hit.parent.children.filter((c): c is DesignElement => 'tag' in c && c.id !== id);
          const at = siblings.findIndex((c) => c.id === target.id);
          return { op: 'move' as const, board: boardId, id, at: { parent: hit.parent.id, index: target.mode === 'after' ? at + 1 : at } };
        })();
    if (!op) return { ok: false, detail: 'The place to move to is not on this board.' };
    const step = applyOps(working, [op]);
    if (!step.ok) return { ok: false, detail: step.detail };
    working = step.design;
    ops.push(op);
  }
  return { ok: true, ops };
}

/** A keyboard move: up or down past a sibling, into the sibling above as its last child, or out past its parent. */
export function keyMoveOps(design: Design, boardId: string, id: string, key: 'up' | 'down' | 'indent' | 'outdent'): MoveOutcome {
  const board = design.boards.find((b) => b.id === boardId);
  if (!board) return { ok: false, detail: 'That board is gone.' };
  const hit = findNode(board.root, id);
  if (!hit?.parent) return { ok: false, detail: 'The board frame cannot be moved.' };
  const siblings = hit.parent.children.filter((c): c is DesignElement => 'tag' in c);
  const at = siblings.findIndex((c) => c.id === id);
  if (key === 'up' || key === 'indent') {
    const prev = siblings[at - 1];
    if (!prev) return { ok: false, detail: key === 'up' ? 'It is already at the top of its group.' : 'There is nothing above it to go into.' };
    return moveOps(design, boardId, [id], { id: prev.id, mode: key === 'up' ? 'before' : 'inside' });
  }
  if (key === 'down') {
    const next = siblings[at + 1];
    if (!next) return { ok: false, detail: 'It is already at the bottom of its group.' };
    return moveOps(design, boardId, [id], { id: next.id, mode: 'after' });
  }
  // outdent: after its parent, unless the parent is the board frame.
  const grand = findNode(board.root, hit.parent.id);
  if (!grand?.parent) return { ok: false, detail: 'It is already at the top level.' };
  return moveOps(design, boardId, [id], { id: hit.parent.id, mode: 'after' });
}
