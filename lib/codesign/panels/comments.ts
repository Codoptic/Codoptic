/**
 * The Comments panel's rules. A comment is content written by a person (or by Codesign, when it replies): it is pinned to a
 * board, or to an element on it, and it is never run as an instruction. Sending one to the chat only puts its words in the
 * message box, quoted, for the person to read and send. Pure.
 */
import type { Board, Comment, Design, DesignElement, DesignOp } from '@/lib/codesign/types';
import { layerName } from './layers';

export const COMMENT_MAX = 2000;

export function findIn(root: DesignElement | undefined, id: string): DesignElement | undefined {
  if (!root) return undefined;
  if (root.id === id) return root;
  for (const child of root.children) {
    if (!('tag' in child)) continue;
    const hit = findIn(child, id);
    if (hit) return hit;
  }
  return undefined;
}

/** A readable id for a new comment: letters, digits and dashes, so it passes the design's id rule. */
export function newCommentId(now: number, random: string): string {
  return `c${now.toString(36)}${random.replace(/[^a-z0-9]/gi, '').slice(0, 6).toLowerCase()}`;
}

/** Where a comment is, and whether it is still there. An element that was removed leaves the comment, which says so. */
export function targetOf(design: Design, comment: Comment): { board: Board | undefined; label: string; gone: boolean } {
  const board = design.boards.find((b) => b.id === comment.board);
  if (!board) return { board: undefined, label: 'A board that was removed', gone: true };
  if (comment.element === undefined) return { board, label: board.name, gone: false };
  const el = findIn(board.root, comment.element);
  if (!el) return { board, label: 'An element that was removed', gone: true };
  return { board, label: layerName(el), gone: false };
}

export function cleanText(text: string): string | null {
  const t = text.trim();
  return t && t.length <= COMMENT_MAX ? t : null;
}

/** A new comment. `at` is a place on the board, 0 to 1 of its width and height. */
export function newComment(input: { id: string; board: string; element?: string; at: [number, number]; text: string; now: number }): Comment | null {
  const text = cleanText(input.text);
  if (!text) return null;
  const c: Comment = { id: input.id, board: input.board, at: input.at, text, by: 'person', createdAt: input.now, replies: [] };
  if (input.element !== undefined) c.element = input.element;
  return c;
}

export function addOps(comment: Comment): DesignOp[] {
  return [{ op: 'comment.put', comment }];
}

export function replyOps(comment: Comment, text: string, now: number): DesignOp[] | null {
  const t = cleanText(text);
  if (!t) return null;
  return [{ op: 'comment.put', comment: { ...comment, replies: [...comment.replies, { text: t, by: 'person', at: now }] } }];
}

export function resolveOps(comment: Comment, resolved: boolean, now: number): DesignOp[] {
  const next: Comment = { ...comment };
  if (resolved) next.resolvedAt = now;
  else delete next.resolvedAt;
  return [{ op: 'comment.put', comment: next }];
}

export function deleteOps(comment: Comment): DesignOp[] {
  return [{ op: 'comment.remove', id: comment.id }];
}

/** The words for the message box: quoted, with where they are, so the chat reads them as a person's comment. */
export function chatDraftFor(design: Design, comments: Comment[]): string {
  return comments
    .map((c) => {
      const { board, label } = targetOf(design, c);
      const where = board ? `${label} on ${board.name}` : label;
      return `Comment on ${where}: "${c.text}"`;
    })
    .join('\n');
}
