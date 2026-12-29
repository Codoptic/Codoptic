import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ZodType } from 'zod';
import { writeFileAtomic } from './atomicWrite';
import { withFileLock } from './fileLock';

/** Small JSON records in the user's state folder, one file each: comparisons and code reviews. Never holds a key. */

const ID = /^[a-f0-9]{12}$/;
export const newRecordId = (): string => randomBytes(6).toString('hex');

export interface StoredRecord {
  id: string;
  createdAt: number;
  updatedAt: number;
  /** The process working on it. */
  pid: number;
}

/** Whether the process that was working on a record is still there. */
export function ownerIsAlive(pid: number): boolean {
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: it exists and belongs to someone else.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export function recordStore<T extends StoredRecord>(folder: string, schema: ZodType<T>, whenOwnerDied: (record: T) => T) {
  const dir = () => path.join(process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic', 'projects'), folder);
  const file = (id: string) => {
    if (!ID.test(id)) throw new Error('There is no such record.');
    return path.join(dir(), `${id}.json`);
  };
  const store = {
    async create(record: T): Promise<void> {
      await fs.mkdir(dir(), { recursive: true, mode: 0o700 });
      await writeFileAtomic(file(record.id), JSON.stringify(record));
    },
    async load(id: string): Promise<T | null> {
      try {
        const parsed = schema.safeParse(JSON.parse(await fs.readFile(file(id), 'utf8')));
        if (!parsed.success) return null;
        return ownerIsAlive(parsed.data.pid) ? parsed.data : whenOwnerDied(parsed.data);
      } catch {
        return null;
      }
    },
    async list(limit = 30): Promise<T[]> {
      const names = await fs.readdir(dir()).catch(() => [] as string[]);
      const all = await Promise.all(names.filter((name) => name.endsWith('.json')).map((name) => store.load(name.slice(0, -5))));
      return all.filter((item): item is Awaited<T> & T => item !== null).sort((a, b) => b.createdAt - a.createdAt).slice(0, limit);
    },
    /** Deletes the record. Refused by the caller while the record is being worked on. */
    async remove(id: string): Promise<void> {
      await fs.rm(file(id), { force: true });
    },
    async update(id: string, change: (record: T) => void): Promise<T> {
      const target = file(id);
      return withFileLock(target, async () => {
        const record = schema.parse(JSON.parse(await fs.readFile(target, 'utf8')));
        change(record);
        record.updatedAt = Date.now();
        await writeFileAtomic(target, JSON.stringify(record));
        return record;
      });
    },
  };
  return store;
}
