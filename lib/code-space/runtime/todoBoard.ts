import { promises as fs } from 'node:fs';
import path from 'node:path';
import { projectStatePath } from '@/lib/code-space/projectStateDir';
import { processShared } from '@/lib/processShared';
import { dependencyLoops } from './team/dependencyLoops';

export interface LiveTodo {
  id: string;
  text: string;
  done: boolean;
  /** The requirement this item works towards (R1, R2...), the same id the plan and the ledger use. */
  requirementId?: string;
  /** The helper that claimed the item. Set by a claim, cleared when that helper ends. */
  owner?: string;
  /** Items that must be done before this one can be claimed. */
  dependsOn?: string[];
  /** Files the item changes. Two open items that name one file cannot be claimed together: the claim takes both or neither. */
  files?: string[];
  updatedAt: number;
}

/** One item as written to the list. */
export interface WriteTodo {
  id?: string;
  text: string;
  done?: boolean;
  requirementId?: string;
  dependsOn?: string[];
  files?: string[];
}

/** The task list of each live run, so the task panel can show who holds each item. */
const boards = processShared('todoBoard.runs', () => new Map<string, TodoBoard>());
export function registerTodoBoard(runId: string, board: TodoBoard): void {
  boards.set(runId, board);
}
export function unregisterTodoBoard(runId: string, board: TodoBoard): void {
  if (boards.get(runId) === board) boards.delete(runId);
}
export function todoBoardOfRun(runId: string): TodoBoard | undefined {
  return boards.get(runId);
}

/** A carried-over list older than this belongs to a different piece of work and is ignored. */
const CARRY_OVER_MAX_AGE_MS = 100 * 24 * 60 * 60 * 1000;

export const todoFile = (root: string, sessionId: string): string => projectStatePath(root, 'todos', `${sessionId.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 80)}.json`);

export class TodoBoard {
  private readonly items = new Map<string, LiveTodo>();
  /** Items restored from an earlier run in the same session (empty for a fresh board). */
  carriedOver = 0;
  private persistFile?: string;
  private saving: Promise<void> = Promise.resolve();
  /** The set of missing ids the lead was last told about (see stalledOnMissing). */
  private missingNoted?: string;

  constructor(private readonly runId: string) {}

  /**
   * Board for a run that remembers the session's list: follow-up prompts ("continue", "now do the rest")
   * start from the previous run's open items instead of an empty list. Best effort; never throws.
   */
  static async forSession(root: string, sessionId: string, runId: string): Promise<TodoBoard> {
    const board = new TodoBoard(runId);
    board.persistFile = todoFile(root, sessionId);
    try {
      const saved = JSON.parse(await fs.readFile(board.persistFile, 'utf8')) as { items?: LiveTodo[] };
      const now = Date.now();
      const open = (saved.items ?? []).filter((item) => item && typeof item.text === 'string' && !item.done && now - (item.updatedAt ?? 0) < CARRY_OVER_MAX_AGE_MS);
      // A claim does not survive a restart: the helper that held it was cut off with the process, so the item is open again.
      for (const item of open) board.items.set(item.id, { ...item, owner: undefined });
      board.carriedOver = open.length;
    } catch {
      // No saved list, or it is unreadable: start empty.
    }
    return board;
  }

  /** Wait for any pending save; used by tests and at run end. */
  flush(): Promise<void> {
    return this.saving;
  }

  private save(): void {
    const file = this.persistFile;
    if (!file) return;
    const payload = JSON.stringify({ runId: this.runId, items: this.list() });
    this.saving = this.saving
      .then(async () => {
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(file, payload, 'utf8');
      })
      .catch(() => undefined);
  }

  hasOpenItems(): boolean {
    return this.list().some((item) => !item.done);
  }

  /** Writes the list, or refuses it whole when its dependencies form a loop. Links to items not on the list are kept, with a note. */
  writeChecked(todos: WriteTodo[]): { ok: true; items: LiveTodo[]; notes: string[] } | { ok: false; reason: string } {
    const now = Date.now();
    // todo_write is documented as "create or replace": a rewritten list must not leave the old items
    // behind (they were never cleared, so finished and stale tasks piled up and blocked nothing).
    const incoming = todos.filter((todo) => typeof todo.text === 'string' && todo.text.trim());
    const ids = incoming.map((todo, index) => todo.id?.trim() || `todo:${this.runId}:${index + 1}`);
    const waits = new Map(incoming.map((todo, index) => [ids[index]!, (todo.dependsOn ?? []).map((dep) => dep.trim()).filter(Boolean)] as const));
    const loops = dependencyLoops(waits);
    if (loops.length) return { ok: false, reason: `The task list was not written: ${loops.join('; ')} wait for each other in a loop. Take one dependency out of each loop and write the list again.` };
    const notes: string[] = [];
    for (const [id, deps] of waits) {
      for (const dep of deps) if (!waits.has(dep)) notes.push(`${id} needs ${dep}, which is not on the list. It counts as not ready until ${dep} is added and done.`);
    }
    // A rewrite keeps a claim on an item that is still there, so a helper's work is not handed on by a re-plan.
    const claimed = new Map([...this.items].filter(([, item]) => item.owner).map(([id, item]) => [id, item.owner!]));
    if (incoming.length) this.items.clear();
    const written: LiveTodo[] = [];
    for (const [index, todo] of incoming.entries()) {
      const id = ids[index]!;
      const dependsOn = waits.get(id) ?? [];
      const files = (todo.files ?? []).map((file) => file.trim()).filter(Boolean);
      const item: LiveTodo = {
        id,
        text: todo.text.trim(),
        done: Boolean(todo.done),
        ...(todo.requirementId?.trim() ? { requirementId: todo.requirementId.trim() } : {}),
        ...(claimed.get(id) ? { owner: claimed.get(id) } : {}),
        ...(dependsOn.length ? { dependsOn } : {}),
        ...(files.length ? { files } : {}),
        updatedAt: now,
      };
      this.items.set(id, item);
      written.push(item);
    }
    this.save();
    return { ok: true, items: written, notes };
  }

  write(todos: WriteTodo[]): LiveTodo[] {
    const result = this.writeChecked(todos);
    return result.ok ? result.items : [];
  }

  update(id: string, patch: Partial<Pick<LiveTodo, 'text' | 'done'>>): LiveTodo | null {
    const current = this.items.get(id);
    if (!current) return null;
    // An explicit `text: undefined` in the patch used to overwrite the text; only defined fields apply.
    const next: LiveTodo = {
      ...current,
      ...(patch.text !== undefined ? { text: patch.text.trim() || current.text } : {}),
      ...(patch.done !== undefined ? { done: patch.done } : {}),
      updatedAt: Date.now(),
    };
    this.items.set(id, next);
    this.save();
    return next;
  }

  list(): LiveTodo[] {
    return [...this.items.values()];
  }

  /**
   * Gives an open item to a helper. Synchronous, so two helpers that ask at once cannot both get it: the second is refused
   * with who holds it. An item that names files is claimed with all of them or none: a file another open item holds refuses it.
   * A refusal says what is free now, so the helper can take that instead.
   */
  claim(id: string, owner: string): { ok: true; item: LiveTodo } | { ok: false; reason: string } {
    const current = this.items.get(id);
    if (!current) return { ok: false, reason: `No item ${id} on the task list.${this.freeNote(id, owner)}` };
    if (current.done) return { ok: false, reason: `${id} is already done.${this.freeNote(id, owner)}` };
    if (current.owner && current.owner !== owner) return { ok: false, reason: `${id} is claimed by ${current.owner}.${this.freeNote(id, owner)}` };
    const waiting = this.waitingOn(current);
    if (waiting.length) return { ok: false, reason: `${id} waits for ${waiting.join(', ')}, which ${waiting.length === 1 ? 'is' : 'are'} not done yet.${this.freeNote(id, owner)}` };
    const held = this.heldFile(current, owner);
    if (held) return { ok: false, reason: `${id} names ${held.file}, which is held by ${held.holder.owner} on ${held.holder.id}.${this.freeNote(id, owner)}` };
    const next: LiveTodo = { ...current, owner, updatedAt: Date.now() };
    this.items.set(id, next);
    this.save();
    return { ok: true, item: next };
  }

  /** The first file of an item that another owner's open item holds, and that item. */
  private heldFile(item: LiveTodo, owner?: string): { file: string; holder: LiveTodo } | undefined {
    for (const file of item.files ?? []) {
      const holder = this.list().find((other) => other.id !== item.id && !other.done && other.owner && other.owner !== owner && other.files?.includes(file));
      if (holder) return { file, holder };
    }
    return undefined;
  }

  /** The items a helper could take now: open, unclaimed, not waiting on anything, and with no file another owner holds. */
  freeItems(except?: string, owner?: string): string[] {
    return this.list().filter((item) => item.id !== except && !item.done && !item.owner && this.waitingOn(item).length === 0 && !this.heldFile(item, owner)).map((item) => item.id);
  }

  private freeNote(except: string, owner?: string): string {
    const free = this.freeItems(except, owner);
    return free.length ? ` Free now: ${free.join(', ')}.` : ' Nothing else is free now.';
  }

  /** The open items this one waits for. An item that names an unknown item waits for it too, so a typo does not look free. */
  waitingOn(item: LiveTodo): string[] {
    return (item.dependsOn ?? []).filter((dep) => this.items.get(dep)?.done !== true);
  }

  /**
   * The lead's one line, when nothing open can start now and no helper holds an open item, but some open item waits for an id that
   * is not on the list. Said once for each set of missing ids; a later end with the same gap says nothing.
   */
  stalledOnMissing(): string | undefined {
    const open = this.list().filter((item) => !item.done);
    if (!open.length || open.some((item) => item.owner) || this.freeItems().length) return undefined;
    const missing = new Map<string, string[]>();
    for (const item of open) {
      const gaps = (item.dependsOn ?? []).filter((dep) => !this.items.has(dep));
      if (gaps.length) missing.set(item.id, gaps);
    }
    if (!missing.size) return undefined;
    const key = [...new Set([...missing.values()].flat())].sort().join(',');
    if (this.missingNoted === key) return undefined;
    this.missingNoted = key;
    const waits = [...missing].map(([id, gaps]) => `${id} waits for ${gaps.join(', ')}`).join('; ');
    return `Nothing else on the list can start. ${waits}, which is not on the list. Add the missing item, or say it is not needed.`;
  }

  /** Gives back the open items a helper claimed, when it ends. Done items keep their owner as a record. */
  release(owner: string): string[] {
    const released: string[] = [];
    for (const [id, item] of this.items) {
      if (item.owner !== owner || item.done) continue;
      this.items.set(id, { ...item, owner: undefined, updatedAt: Date.now() });
      released.push(id);
    }
    if (released.length) this.save();
    return released;
  }

  format(): string {
    const items = this.list();
    if (!items.length) return 'Live TODOs: none yet. Call todo_write to own the task list.';
    return ['Live TODOs:', ...items.map((item) => `- [${item.done ? 'x' : ' '}] ${item.id}${item.requirementId ? ` (${item.requirementId})` : ''}: ${item.text}${item.owner ? ` [owner ${item.owner}]` : ''}${!item.done && this.waitingOn(item).length ? ` [blocked: waits for ${this.waitingOn(item).join(', ')}]` : ''}`)].join('\n');
  }
}
