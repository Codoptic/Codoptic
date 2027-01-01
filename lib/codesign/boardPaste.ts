/**
 * Plans a paste of copied boards or elements into a design. Pure: it returns the operations to send and what could not be kept.
 * Every new id is fresh. A press or link that pointed at something the copy did not bring, and is not in the design it is pasted
 * into, is removed (a link loses its address and keeps its words) and counted, so the paste can say so. A picture the paste
 * could not copy is named and its picture is left out.
 */
import type { Clip } from './boardClip';
import type { Board, DesignElement, DesignOp, Design, Interaction } from './types';

export interface PasteOptions {
  target: Design;
  clip: Clip;
  nextId: () => string;
  /** Where a pasted board goes, relative to the copied one. */
  offset: { dx: number; dy: number };
  /** For elements: the board and the element they go into. Boards are pasted when this is not given. */
  into?: { board: string; parent: string };
  /** The pictures now in the target design, by their id in the copy. Same-design copies map each picture to itself. */
  pictures: Record<string, string>;
}

export interface PasteResult {
  ops: DesignOp[];
  boardIds: string[];
  elementIds: string[];
  /** How many links and presses were taken out, because their target was not brought and is not in this design. */
  removedLinks: number;
  /** Names of pictures that could not be brought, and left out. */
  missingPictures: string[];
}

const ASSET_ATTR = /^asset:([A-Za-z0-9_-]{1,64})$/;
const ASSET_STYLE = /asset\(([A-Za-z0-9_-]{1,64})\)/gi;

function assetIdsIn(el: DesignElement, out: Set<string>): void {
  const src = el.attrs?.src;
  const match = src ? ASSET_ATTR.exec(src) : null;
  if (match) out.add(match[1]!);
  for (const value of Object.values(el.style)) for (const m of value.matchAll(ASSET_STYLE)) out.add(m[1]!);
  for (const child of el.children) if ('tag' in child) assetIdsIn(child, out);
}

/** The ids of an element and of everything in it, added to `out`. */
function collectIds(el: DesignElement, out: Set<string>): void {
  out.add(el.id);
  for (const child of el.children) if ('tag' in child) collectIds(child, out);
}

/** The picture ids a copy uses, so the paste can copy them first. */
export function picturesUsedBy(clip: Clip): string[] {
  const out = new Set<string>();
  for (const b of clip.boards) assetIdsIn(b.root, out);
  for (const e of clip.elements) assetIdsIn(e, out);
  return [...out];
}

export function planPaste(opts: PasteOptions): PasteResult {
  const { target, clip } = opts;
  const sameDesign = clip.fromDesign === target.id;
  const sources: Array<{ board?: Board; root: DesignElement }> = opts.into
    ? clip.elements.map((root) => ({ root }))
    : clip.boards.map((board) => ({ board, root: board.root }));

  // Every copied element gets a new id; a copied board's root is one of them, so a link to the root becomes a link to the copy.
  const idMap = new Map<string, string>();
  const boardMap = new Map<string, string>();
  const mapTree = (el: DesignElement) => {
    idMap.set(el.id, opts.nextId());
    for (const child of el.children) if ('tag' in child) mapTree(child);
  };
  for (const s of sources) {
    mapTree(s.root);
    if (s.board) boardMap.set(s.board.id, opts.nextId());
  }
  for (const s of sources) if (s.board) boardMap.set(s.board.root.id, boardMap.get(s.board.id)!);
  const newBoardFor = (id: string) => boardMap.get(id);
  const targetHasBoard = (id: string) => sameDesign && target.boards.some((b) => b.id === id);
  // Every element that is on a board of this design: an action or link to one of them is kept, as it is still there.
  const elementsHere = new Set<string>();
  if (sameDesign) for (const b of target.boards) collectIds(b.root, elementsHere);
  const targetHasRoot = (id: string) => sameDesign && target.boards.some((b) => b.root.id === id);

  let removedLinks = 0;
  const missing = new Set<string>();
  const pictureName = (id: string) => clip.assets[id]?.name ?? id;
  const pictureFor = (id: string): string | undefined => (sameDesign ? id : opts.pictures[id]);

  /** A board the press or link names, in the pasted design, or undefined when it is not there. */
  const boardRef = (id: string): string | undefined => {
    const copied = newBoardFor(id);
    if (copied) return copied;
    return targetHasBoard(id) ? id : undefined;
  };
  const rootRef = (id: string): string | undefined => {
    const copied = idMap.get(id);
    if (copied && sources.some((s) => s.board?.root.id === id)) return copied;
    return targetHasRoot(id) ? id : undefined;
  };

  const fixInteraction = (i: Interaction): Interaction | null => {
    if (i.do === 'go') {
      const board = boardRef(i.board);
      return board ? { ...i, board } : null;
    }
    if (i.do === 'show' || i.do === 'hide' || i.do === 'toggle') {
      const element = idMap.get(i.element) ?? (elementsHere.has(i.element) ? i.element : undefined);
      return element ? { ...i, element } : null;
    }
    return i;
  };

  const copyTree = (el: DesignElement): DesignElement | null => {
    const style: Record<string, string> = {};
    for (const [name, value] of Object.entries(el.style)) {
      let unknown = false;
      const next = value.replace(ASSET_STYLE, (_m, id: string) => {
        const mapped = pictureFor(id);
        if (!mapped) {
          unknown = true;
          missing.add(pictureName(id));
          return 'none';
        }
        return `asset(${mapped})`;
      });
      if (!unknown) style[name] = next;
    }
    const attrs = el.attrs ? { ...el.attrs } : undefined;
    if (attrs?.src) {
      const match = ASSET_ATTR.exec(attrs.src);
      if (match) {
        const mapped = pictureFor(match[1]!);
        if (!mapped) {
          missing.add(pictureName(match[1]!));
          return null; // a picture that cannot be brought leaves its place out, and is named
        }
        attrs.src = `asset:${mapped}`;
      }
    }
    if (attrs?.href?.startsWith('#')) {
      const name = attrs.href.slice(1);
      const root = rootRef(name);
      const element = idMap.get(name);
      if (root) attrs.href = `#${root}`;
      else if (element) attrs.href = `#${element}`;
      else if (elementsHere.has(name)) attrs.href = `#${name}`;
      else {
        // The words stay; the link goes.
        removedLinks += 1;
        delete attrs.href;
      }
    }
    const children: DesignElement['children'] = [];
    for (const child of el.children) {
      if ('tag' in child) {
        const copy = copyTree(child);
        if (copy) children.push(copy);
      } else children.push({ ...child });
    }
    const interactions = el.interactions?.map((i) => fixInteraction(i)).filter((i): i is Interaction => {
      if (i === null) removedLinks += 1;
      return i !== null;
    });
    const out: DesignElement = {
      ...el,
      id: idMap.get(el.id)!,
      style,
      attrs: attrs && Object.keys(attrs).length ? attrs : undefined,
      children,
      interactions: interactions?.length ? interactions : undefined,
    };
    if (!out.attrs) delete out.attrs;
    if (!out.interactions) delete out.interactions;
    if (out.tag === 'a' && !out.attrs?.href) out.tag = 'span';
    return out;
  };

  const ops: DesignOp[] = [];
  const boardIds: string[] = [];
  const elementIds: string[] = [];
  if (opts.into) {
    for (const root of clip.elements) {
      const copy = copyTree(root);
      if (!copy) continue;
      ops.push({ op: 'insert', board: opts.into.board, at: { parent: opts.into.parent }, element: copy });
      elementIds.push(copy.id);
    }
  } else {
    for (const b of clip.boards) {
      const root = copyTree(b.root);
      if (!root) continue;
      const id = newBoardFor(b.id)!;
      const page = sameDesign ? b.page : (target.pages[0]?.id ?? b.page);
      const board: Board = { ...b, id, x: b.x + opts.offset.dx, y: b.y + opts.offset.dy, page, root };
      ops.push({ op: 'board.add', board });
      boardIds.push(id);
    }
  }
  return { ops, boardIds, elementIds, removedLinks, missingPictures: [...missing] };
}

/** The picture ids used anywhere in these trees. */
export function picturesInTrees(roots: DesignElement[]): string[] {
  const out = new Set<string>();
  for (const r of roots) assetIdsIn(r, out);
  return [...out];
}

/** What the person is told when a copy could not be kept. */
export function copyFailure(why: 'too-big' | 'blocked'): string {
  return why === 'too-big' ? 'That is too big to keep for a paste. Copy fewer boards or elements.' : 'The copy could not be kept in this browser.';
}

/** What the person is told after a paste, in plain words; null when there is nothing to say. */
export function pasteReport(pasted: number, removedLinks: number, missingPictures: string[]): string | null {
  const parts: string[] = [];
  if (pasted === 0) parts.push('Nothing was pasted.');
  if (removedLinks > 0) parts.push(`${removedLinks} ${removedLinks === 1 ? 'link was' : 'links were'} removed, because ${removedLinks === 1 ? 'its target is' : 'their targets are'} not in this design.`);
  if (missingPictures.length) parts.push(`These pictures could not be brought and were left out: ${missingPictures.join(', ')}.`);
  return parts.length ? parts.join(' ') : null;
}
