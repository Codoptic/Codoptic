export interface LiveTodo {
  id: string;
  text: string;
  done: boolean;
  updatedAt: number;
}

export class TodoBoard {
  private readonly items = new Map<string, LiveTodo>();

  constructor(private readonly runId: string) {}

  write(todos: Array<{ id?: string; text: string; done?: boolean }>): LiveTodo[] {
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
        updatedAt: now,
      };
      this.items.set(id, item);
      written.push(item);
    }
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
    return next;
  }

  list(): LiveTodo[] {
    return [...this.items.values()];
  }

  format(): string {
    const items = this.list();
    if (!items.length) return 'Live TODOs: none yet. Call todo_write to own the task list.';
    return ['Live TODOs:', ...items.map((item) => `- [${item.done ? 'x' : ' '}] ${item.id}: ${item.text}`)].join('\n');
  }
}
