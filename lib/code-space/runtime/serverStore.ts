import { promises as fs } from 'node:fs';
import path from 'node:path';
import type {
  CheckpointRecord,
  ContextLedgerRecord,
  CoworkingRunRecord,
  MemoryRecord,
  MessageRecord,
  PatchRecord,
  ProjectRecord,
  ReviewCommentRecord,
  RunRecord,
  ScheduledWorkRecordType,
  SessionRecord,
  SubagentDeliverableRecordType,
  TodoRecord,
  ToolCallRecord,
  WorkGraphRecord,
} from '@/lib/code-space/domain';
import { writeFileAtomic } from './atomicWrite';

export interface CodeSpaceServerData {
  projects: ProjectRecord[];
  sessions: SessionRecord[];
  runs: RunRecord[];
  messages: MessageRecord[];
  toolCalls: ToolCallRecord[];
  patches: PatchRecord[];
  checkpoints: CheckpointRecord[];
  todos: TodoRecord[];
  reviewComments: ReviewCommentRecord[];
  memories: MemoryRecord[];
  coworkingRuns: CoworkingRunRecord[];
  workGraphs: WorkGraphRecord[];
  contextLedgerEntries: ContextLedgerRecord[];
  subagentDeliverables: SubagentDeliverableRecordType[];
  scheduledWork: ScheduledWorkRecordType[];
}

/** A fresh empty store. A shallow copy of one shared object let every store in the process write into the same arrays. */
function emptyData(): CodeSpaceServerData {
  return structuredClone(EMPTY_DATA);
}

const EMPTY_DATA: CodeSpaceServerData = {
  projects: [],
  sessions: [],
  runs: [],
  messages: [],
  toolCalls: [],
  patches: [],
  checkpoints: [],
  todos: [],
  reviewComments: [],
  memories: [],
  coworkingRuns: [],
  workGraphs: [],
  contextLedgerEntries: [],
  subagentDeliverables: [],
  scheduledWork: [],
};

function dataPath(): string {
  if (process.env.CODE_SPACE_SERVER_STORE_PATH) return process.env.CODE_SPACE_SERVER_STORE_PATH;
  const cwd = process.cwd();
  return path.join(cwd, '.codoptic-cache', 'server-store.json');
}

/** Records kept of each kind. The file is rewritten whole on every change, so it cannot be left to grow. */
export const KEPT_PER_COLLECTION = 1_000;

/** Drops all but the newest records of each kind (they are appended as they are made). True when any were dropped. */
function trim(data: CodeSpaceServerData, kept: number): boolean {
  let trimmed = false;
  for (const list of Object.values(data)) {
    if (!Array.isArray(list) || list.length <= kept) continue;
    list.splice(0, list.length - kept);
    trimmed = true;
  }
  return trimmed;
}

export class JsonCodeSpaceStore {
  private writeQueue: Promise<unknown> = Promise.resolve();

  constructor(private readonly filePath = dataPath(), private readonly kept = KEPT_PER_COLLECTION) {}

  /**
   * A store file that does not parse is kept aside on the next write, and the previous good generation is read
   * instead, so one bad write does not take every run with it (audit F5). Neither generation readable is an error.
   */
  async read(): Promise<CodeSpaceServerData> {
    return (await this.readWithSource()).data;
  }

  private async readWithSource(): Promise<{ data: CodeSpaceServerData; source: 'main' | 'previous' | 'empty' }> {
    try {
      return { data: await this.parseFile(this.filePath), source: 'main' };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { data: emptyData(), source: 'empty' };
      if (!(error instanceof SyntaxError)) throw error;
    }
    try {
      return { data: await this.parseFile(this.previousPath), source: 'previous' };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof SyntaxError) {
        throw new Error(`Code-space store is unreadable: ${this.filePath} is corrupt and no good previous generation exists.`);
      }
      throw error;
    }
  }

  private async parseFile(file: string): Promise<CodeSpaceServerData> {
    const raw = await fs.readFile(file, 'utf8');
    return { ...emptyData(), ...(JSON.parse(raw) as Partial<CodeSpaceServerData>) };
  }

  private get previousPath(): string {
    return `${this.filePath}.prev`;
  }

  private async keepUntrimmed(): Promise<void> {
    const backup = `${this.filePath.replace(/\.json$/, '')}.backup.json`;
    await fs.copyFile(this.filePath, backup, fs.constants.COPYFILE_EXCL).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error;
    });
  }

  private async keepPrevious(): Promise<void> {
    const staged = `${this.previousPath}.${process.pid}`;
    try {
      await fs.rm(staged, { force: true });
      await fs.link(this.filePath, staged);
      await fs.rename(staged, this.previousPath);
    } catch {
      // A filesystem without hard links.
      await fs.copyFile(this.filePath, this.previousPath);
    }
  }

  /**
   * Each write is applied to the store as it stands, and a failed mutator rejects only its own update: the queue
   * continues (audit F3). Before a write, the last good file is kept as the previous generation; a corrupt file is
   * kept aside as `<file>.corrupt-<time>` rather than overwritten.
   */
  async update(mutator: (data: CodeSpaceServerData) => void): Promise<CodeSpaceServerData> {
    const run = this.writeQueue.then(async () => {
      const { data, source } = await this.readWithSource();
      mutator(data);
      // The file as it stood before anything was ever dropped from it is kept once.
      if (trim(data, this.kept) && source === 'main') await this.keepUntrimmed();
      // The last good file becomes the previous generation by a second name for it: the write below replaces the main
      // path with a new file, so nothing is copied.
      if (source === 'main') await this.keepPrevious();
      if (source === 'previous') await fs.rename(this.filePath, `${this.filePath}.corrupt-${Date.now()}`).catch(() => undefined);
      // Compact, and returned from what was written: this file reaches megabytes and is rewritten many times a run.
      const written = JSON.stringify(data);
      await writeFileAtomic(this.filePath, written);
      return JSON.parse(written) as CodeSpaceServerData;
    });
    this.writeQueue = run.then(() => undefined, () => undefined);
    return run;
  }

  async upsert<K extends keyof CodeSpaceServerData>(collection: K, item: CodeSpaceServerData[K][number] & { id: string }): Promise<void> {
    await this.update((data) => {
      const list = data[collection] as Array<typeof item>;
      const index = list.findIndex((entry) => entry.id === item.id);
      if (index >= 0) list[index] = item;
      else list.push(item);
    });
  }
}

const PROCESS_STARTED_AT = Date.now();
export const INTERRUPTED_RUN_MESSAGE = 'Interrupted: the server stopped before this run finished. Its conversation is saved; send a message to continue from it.';

/**
 * A run that was still running or queued when the server stopped can never finish: its worker is gone. Mark it
 * failed with the reason, so the UI does not show it running forever. Only runs created before this process
 * started are touched; a run this process started is always newer than its start time.
 */
export async function markInterruptedRuns(store: JsonCodeSpaceStore, startedBefore = PROCESS_STARTED_AT): Promise<number> {
  let count = 0;
  await store.update((data) => {
    const now = Date.now();
    for (const run of data.runs) {
      if (run.status !== 'running' && run.status !== 'queued') continue;
      if (run.createdAt >= startedBefore) continue;
      run.status = 'failed';
      run.error = INTERRUPTED_RUN_MESSAGE;
      run.completedAt = now;
      run.updatedAt = now;
      count += 1;
    }
  });
  return count;
}

const globalStore = globalThis as typeof globalThis & { __codeSpaceServerStore?: JsonCodeSpaceStore };

export function getCodeSpaceStore(): JsonCodeSpaceStore {
  globalStore.__codeSpaceServerStore ??= new JsonCodeSpaceStore();
  return globalStore.__codeSpaceServerStore;
}
