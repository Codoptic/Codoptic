import { promises as fs } from 'node:fs';
import path from 'node:path';
import { projectStatePath } from '@/lib/code-space/projectStateDir';

export interface LiveTodo {
  id: string;
  text: string;
  done: boolean;
  /** The requirement this item works towards (R1, R2...), the same id the plan and the ledger use. */
  requirementId?: string;
  updatedAt: number;
}

/** A carried-over list older than this belongs to a different piece of work and is ignored. */
const CARRY_OVER_MAX_AGE_MS = 100 * 24 * 60 * 60 * 1000;

export class TodoBoard {
  private readonly items = new Map<string, LiveTodo>();
  /** Items restored from an earlier run in the same session (empty for a fresh board). */
  carriedOver = 0;
  private persistFile?: string;
  private saving: Promise<void> = Promise.resolve();

  constructor(private readonly runId: string) {}

  /**
   * Board for a run that remembers the session's list: follow-up prompts ("continue", "now do the rest")
   * start from the previous run's open items instead of an empty list. Best effort; never throws.
   */
  static async forSession(root: string, sessionId: string, runId: string): Promise<TodoBoard> {
    const board = new TodoBoard(runId);
    board.persistFile = projectStatePath(root, 'todos', `${sessionId.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 80)}.json`);
    try {
      const saved = JSON.parse(await fs.readFile(board.persistFile, 'utf8')) as { items?: LiveTodo[] };
      const now = Date.now();
      const open = (saved.items ?? []).filter((item) => item && typeof item.text === 'string' && !item.done && now - (item.updatedAt ?? 0) < CARRY_OVER_MAX_AGE_MS);
      for (const item of open) board.items.set(item.id, item);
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

  write(todos: Array<{ id?: string; text: string; done?: boolean; requirementId?: string }>): LiveTodo[] {
    const now = Date.now();
    const written: LiveTodo[] = [];
    // todo_write is documented as "create or replace": a rewritten list must not leave the old items
    // behind (they were never cleared, so finished and stale tasks piled up and blocked nothing).
    const incoming = todos.filter((todo) => typeof todo.text === 'string' && todo.text.trim());
    if (incoming.length) this.items.clear();
    for (const [index, todo] of incoming.entries()) {
      const id = todo.id?.trim() || `todo:${this.runId}:${index + 1}`;
      const item: LiveTodo = {
        id,
        text: todo.text.trim(),
        done: Boolean(todo.done),
        ...(todo.requirementId?.trim() ? { requirementId: todo.requirementId.trim() } : {}),
        updatedAt: now,
      };
      this.items.set(id, item);
      written.push(item);
    }
    this.save();
    return written;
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

  format(): string {
    const items = this.list();
    if (!items.length) return 'Live TODOs: none yet. Call todo_write to own the task list.';
    return ['Live TODOs:', ...items.map((item) => `- [${item.done ? 'x' : ' '}] ${item.id}${item.requirementId ? ` (${item.requirementId})` : ''}: ${item.text}`)].join('\n');
  }
}
