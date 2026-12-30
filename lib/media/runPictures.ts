/**
 * The pictures one Code Space run saved, kept on the Mac in the run's own record. A phone asks for a picture by run and picture
 * id only; the file is found here, from the record, and never from a path the phone sends.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { mediaRoot } from './store';

export interface RunPicture { id: string; rootPath: string; rel: string }

const SAFE_ID = /^[A-Za-z0-9_-]{4,80}$/;

function recordFile(runId: string): string {
  if (!SAFE_ID.test(runId)) throw new Error('The run id is not valid.');
  return path.join(mediaRoot(), 'code-runs', runId, 'pictures.json');
}

function readRecord(runId: string): RunPicture[] {
  const file = recordFile(runId);
  if (!existsSync(file)) return [];
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as RunPicture[];
  } catch {
    return [];
  }
}

/** Adds the pictures a tool saved in the project to the run's record, and returns their picture ids. */
export function recordRunPictures(runId: string, rootPath: string, rels: string[]): string[] {
  const entries = readRecord(runId);
  const ids = rels.map((rel) => {
    const id = randomBytes(12).toString('hex');
    entries.push({ id, rootPath, rel });
    return id;
  });
  const file = recordFile(runId);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(entries));
  return ids;
}

/** The picture a run saved under this id, or null. Another run's id finds nothing. */
export function findRunPicture(runId: string, pictureId: string): RunPicture | null {
  if (!SAFE_ID.test(pictureId)) return null;
  let entries: RunPicture[];
  try {
    entries = readRecord(runId);
  } catch {
    return null;
  }
  return entries.find((entry) => entry.id === pictureId) ?? null;
}
