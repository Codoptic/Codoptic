/**
 * Reads and writes a small JSON file so a crash never leaves it half-written. A missing file is empty; a file that exists
 * but cannot be read is an error, never treated as empty, so nothing is repeated because its record was lost.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';

export class UnreadableRecord extends Error {
  constructor(readonly file: string) {
    super(`The record at ${path.basename(file)} cannot be read.`);
  }
}

export async function readJsonArray<T>(file: string, isRow: (row: unknown) => row is T): Promise<T[]> {
  let raw: string;
  try {
    raw = await fs.readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new UnreadableRecord(file);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new UnreadableRecord(file);
  }
  if (!Array.isArray(parsed)) throw new UnreadableRecord(file);
  return parsed.filter(isRow);
}

/** Writes through a temporary file in the same folder and renames it over the old one. */
export async function writeJsonArray(file: string, rows: unknown[]): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(temp, JSON.stringify(rows, null, 2));
  await fs.rename(temp, file);
}
