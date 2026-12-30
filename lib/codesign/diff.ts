/**
 * The operations that turn one design into another. Restoring a version is one change made of these, so it goes through the
 * same checks, locks and history as any other change. Pure.
 *
 * Order matters: pages, tokens, states and components are put before the boards that use them, and the things a board used
 * are removed only after the boards have changed. Comments are put after boards, so they can point at a new board.
 */
import type { Board, Design, DesignOp } from './types';

/** A stable JSON text: keys sorted, so the same content always compares equal. */
export function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value as object)
      .sort()
      .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${stable((value as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

interface ListOps {
  puts: DesignOp[];
  removes: DesignOp[];
}

/** Puts that take a list from one order and content to another, simulating each one so later indexes are right. */
function listOps<T>(from: T[], to: T[], idOf: (x: T) => string, put: (x: T, index: number) => DesignOp, remove: (id: string) => DesignOp): ListOps {
  const toIds = new Set(to.map(idOf));
  const removes = from.filter((x) => !toIds.has(idOf(x))).map((x) => remove(idOf(x)));
  const cur = from.filter((x) => toIds.has(idOf(x)));
  const puts: DesignOp[] = [];
  to.forEach((target, i) => {
    const j = cur.findIndex((x) => idOf(x) === idOf(target));
    if (j === i && j >= 0 && stable(cur[j]) === stable(target)) return;
    puts.push(put(target, i));
    if (j >= 0) cur.splice(j, 1);
    cur.splice(i, 0, target);
  });
  return { puts, removes };
}

export function diffDesigns(from: Design, to: Design): DesignOp[] {
  const ops: DesignOp[] = [];
  if (from.title !== to.title) ops.push({ op: 'title', title: to.title });

  const pages = listOps(from.pages, to.pages, (p) => p.id, (p, index) => ({ op: 'page.put', page: p, index }), (id) => ({ op: 'page.remove', id }));
  ops.push(...pages.puts);
  const tokens = listOps(from.tokens, to.tokens, (t) => t.name, (t, index) => ({ op: 'token.put', token: t, index }), (name) => ({ op: 'token.remove', name }));
  const tweaks = listOps(from.tweaks, to.tweaks, (t) => t.id, (t, index) => ({ op: 'tweak.put', tweak: t, index }), (id) => ({ op: 'tweak.remove', id }));
  ops.push(...tokens.puts, ...tweaks.puts);
  for (const name of Object.keys(to.states)) if (from.states[name] !== to.states[name]) ops.push({ op: 'state.put', name, value: to.states[name]! });
  const components = listOps(from.components, to.components, (c) => c.id, (c, index) => ({ op: 'component.put', component: c, index }), (id) => ({ op: 'component.remove', id }));
  ops.push(...components.puts);
  for (const [id, asset] of Object.entries(to.assets)) if (stable(from.assets[id]) !== stable(asset)) ops.push({ op: 'asset.put', id, asset });
  const notes = listOps(from.notes, to.notes, (n) => n.id, (note, index) => ({ op: 'note.put', note, index }), (id) => ({ op: 'note.remove', id }));
  ops.push(...notes.puts);

  // Boards: a board that differs is taken out and put back in its place; the order is fixed at the end.
  const toBoardIds = new Set(to.boards.map((b) => b.id));
  for (const b of from.boards) if (!toBoardIds.has(b.id)) ops.push({ op: 'board.remove', board: b.id });
  const cur: Board[] = from.boards.filter((b) => toBoardIds.has(b.id));
  to.boards.forEach((target, i) => {
    const j = cur.findIndex((b) => b.id === target.id);
    if (j >= 0 && stable(cur[j]) === stable(target)) return;
    if (j >= 0) {
      ops.push({ op: 'board.remove', board: target.id });
      cur.splice(j, 1);
    }
    ops.push({ op: 'board.add', board: target, index: i });
    cur.splice(i, 0, target);
  });
  const want = to.boards.map((b) => b.id).join('\n');
  if (cur.map((b) => b.id).join('\n') !== want) ops.push({ op: 'board.order', order: to.boards.map((b) => b.id) });

  const comments = listOps(from.comments, to.comments, (c) => c.id, (comment, index) => ({ op: 'comment.put', comment, index }), (id) => ({ op: 'comment.remove', id }));
  ops.push(...comments.puts);

  ops.push(...notes.removes, ...comments.removes, ...components.removes, ...tweaks.removes, ...tokens.removes);
  for (const name of Object.keys(from.states)) if (!(name in to.states)) ops.push({ op: 'state.remove', name });
  for (const id of Object.keys(from.assets)) if (!(id in to.assets)) ops.push({ op: 'asset.remove', id });
  ops.push(...pages.removes);
  return ops;
}
