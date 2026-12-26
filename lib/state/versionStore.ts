'use client';

import { z } from 'zod';
import { openDb, VERSIONS_STORE } from './persistence';
import { DIAGRAM_TYPES, MAX_DSL_CHARS, overridesSchema, type DiagramTypeName } from './projectSchema';
import type { Overrides } from './store';

/** A named, saved state of one project's diagram: its DSL text, node and group positions, and diagram type. */
export interface DiagramVersion {
  id: string;
  projectName: string;
  label: string;
  dsl: string;
  overrides: Overrides;
  diagramType: DiagramTypeName;
  createdAt: number;
}

export interface NewVersion {
  projectName: string;
  label: string;
  dsl: string;
  overrides: Overrides;
  diagramType: DiagramTypeName;
}

export const VERSION_LABEL_MAX = 120;
/** Older versions of one project are dropped past this, so the store does not grow without end. */
export const MAX_VERSIONS_PER_PROJECT = 50;

const versionRecordSchema = z.object({
  id: z.string().min(1).max(200),
  projectName: z.string().max(200),
  label: z.string().trim().min(1).max(VERSION_LABEL_MAX),
  dsl: z.string().max(MAX_DSL_CHARS),
  overrides: overridesSchema,
  diagramType: z.enum(DIAGRAM_TYPES),
  createdAt: z.number().finite().nonnegative(),
});

function newId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `v-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function parseRecord(raw: unknown): DiagramVersion | null {
  const parsed = versionRecordSchema.safeParse(raw);
  return parsed.success ? (parsed.data as DiagramVersion) : null;
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveVersion(input: NewVersion): Promise<DiagramVersion> {
  const version: DiagramVersion = { ...input, id: newId(), createdAt: Date.now() };
  const checked = parseRecord(version);
  if (!checked) throw new Error('The version could not be saved: its label or diagram text is not valid.');
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(VERSIONS_STORE, 'readwrite');
    tx.objectStore(VERSIONS_STORE).put(checked);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('The version save was cancelled.'));
  });
  await pruneVersions(db, input.projectName);
  return checked;
}

/** Deletes the oldest versions of a project beyond the cap. Failing to prune does not undo the save. */
function pruneVersions(db: IDBDatabase, projectName: string): Promise<void> {
  return new Promise((resolve) => {
    const tx = db.transaction(VERSIONS_STORE, 'readwrite');
    const store = tx.objectStore(VERSIONS_STORE);
    const all = store.index('projectName').getAll(projectName);
    all.onsuccess = () => {
      const rows = (all.result as Array<{ id: string; createdAt: number }>).filter((row) => typeof row.createdAt === 'number');
      rows.sort((a, b) => b.createdAt - a.createdAt);
      for (const old of rows.slice(MAX_VERSIONS_PER_PROJECT)) store.delete(old.id);
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
    tx.onabort = () => resolve();
  });
}

/** Versions of one project, newest first, and how many saved records could not be read and are left out. */
export async function readVersions(projectName: string): Promise<{ versions: DiagramVersion[]; damaged: number }> {
  const db = await openDb();
  const tx = db.transaction(VERSIONS_STORE, 'readonly');
  const rows = (await request(tx.objectStore(VERSIONS_STORE).index('projectName').getAll(projectName))) as unknown[];
  const parsed = rows.map(parseRecord);
  const versions = parsed
    .filter((v): v is DiagramVersion => v !== null)
    .sort((a, b) => b.createdAt - a.createdAt);
  return { versions, damaged: parsed.length - versions.length };
}

export async function listVersions(projectName: string): Promise<DiagramVersion[]> {
  return (await readVersions(projectName)).versions;
}

export async function getVersion(id: string): Promise<DiagramVersion | null> {
  const db = await openDb();
  const tx = db.transaction(VERSIONS_STORE, 'readonly');
  const row = await request(tx.objectStore(VERSIONS_STORE).get(id));
  return row ? parseRecord(row) : null;
}

/** Moves a project's versions to its new name, so a rename does not orphan its history. */
export async function renameProjectVersions(oldName: string, newName: string): Promise<number> {
  if (oldName === newName) return 0;
  const existing = await listVersions(oldName);
  if (existing.length === 0) return 0;
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(VERSIONS_STORE, 'readwrite');
    const store = tx.objectStore(VERSIONS_STORE);
    for (const version of existing) store.put({ ...version, projectName: newName });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('The rename of the versions was cancelled.'));
  });
  return existing.length;
}
