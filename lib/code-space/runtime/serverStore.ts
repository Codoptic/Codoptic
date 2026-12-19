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

export class JsonCodeSpaceStore {
  private writeQueue = Promise.resolve();

  constructor(private readonly filePath = dataPath()) {}

  async read(): Promise<CodeSpaceServerData> {
    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      return { ...emptyData(), ...(JSON.parse(raw) as Partial<CodeSpaceServerData>) };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return emptyData();
      throw error;
    }
  }

  async update(mutator: (data: CodeSpaceServerData) => void): Promise<CodeSpaceServerData> {
    this.writeQueue = this.writeQueue.then(async () => {
      const data = await this.read();
      mutator(data);
      await writeFileAtomic(this.filePath, JSON.stringify(data, null, 2));
    });
    await this.writeQueue;
    return this.read();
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
