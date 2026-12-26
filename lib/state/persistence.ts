'use client';

import type { Overrides, Viewport } from './store';
import { projectFileSchema } from './projectSchema';

const DB_NAME = 'codoptic';
const STORE = 'projects';
/** Version 2 adds the diagram version store. Version 1 databases keep their projects: the upgrade only adds stores. */
export const VERSIONS_STORE = 'diagramVersions';
const VERSION = 2;

export interface ProjectFile {
  format: 'codoptic-project-v1';
  name: string;
  dsl: string;
  overrides: Overrides;
  viewport: Viewport;
  diagramType: string;
  savedAt: number;
}

export function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: 'name' });
      }
      if (!db.objectStoreNames.contains(VERSIONS_STORE)) {
        const versions = db.createObjectStore(VERSIONS_STORE, { keyPath: 'id' });
        versions.createIndex('projectName', 'projectName', { unique: false });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      // Let go when another tab needs to upgrade the database, or that tab waits for this one for ever.
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('Codoptic is open in another tab with an older version. Reload that tab, then try again.'));
  });
}

/** `wanted`, or "wanted 2", "wanted 3" and so on when a saved project already has the name. */
export async function freeProjectName(wanted: string): Promise<string> {
  const taken = new Set((await listProjects().catch(() => [])).map((project) => project.name));
  let name = wanted;
  for (let next = 2; taken.has(name); next += 1) name = `${wanted} ${next}`;
  return name;
}

export async function saveProject(file: ProjectFile): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(file);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/** Stored projects that still match the project format. A damaged record is skipped rather than failing the list. */
export async function listProjects(): Promise<ProjectFile[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const req = tx.objectStore(STORE).getAll();
    req.onsuccess = () => {
      const valid: ProjectFile[] = [];
      for (const item of req.result as unknown[]) {
        const parsed = projectFileSchema.safeParse(item);
        if (parsed.success) valid.push(parsed.data as ProjectFile);
      }
      resolve(valid);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function loadProject(name: string): Promise<ProjectFile | null> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const req = tx.objectStore(STORE).get(name);
    req.onsuccess = () => resolve((req.result as ProjectFile | undefined) ?? null);
    req.onerror = () => reject(req.error);
  });
}

export type RenameResult = 'renamed' | 'missing' | 'exists';

/** Renames a stored project. Refuses when the new name is already taken, so nothing is overwritten. */
export async function renameProject(oldName: string, newName: string): Promise<RenameResult> {
  if (oldName === newName) return 'renamed';
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    const store = tx.objectStore(STORE);
    const getOld = store.get(oldName);
    const getNew = store.get(newName);
    let result: RenameResult = 'missing';
    getNew.onsuccess = () => {
      if (getNew.result) {
        result = 'exists';
        tx.abort();
        return;
      }
      const old = getOld.result as ProjectFile | undefined;
      if (!old) return;
      store.delete(oldName);
      store.put({ ...old, name: newName });
      result = 'renamed';
    };
    // An abort is the "exists" path: it was done on purpose to leave both records untouched.
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => resolve(result);
    tx.onerror = () => reject(tx.error);
  });
}

export async function deleteProject(name: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    // Its saved versions go with it, so a new project of the same name does not inherit them.
    const tx = db.transaction([STORE, VERSIONS_STORE], 'readwrite');
    tx.objectStore(STORE).delete(name);
    const versions = tx.objectStore(VERSIONS_STORE);
    const keys = versions.index('projectName').getAllKeys(name);
    keys.onsuccess = () => keys.result.forEach((key) => versions.delete(key));
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/** A file name that works on every system: no slashes or control characters, short, never empty. */
export function safeDownloadName(name: string): string {
  const cleaned = name.replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100).trim();
  return cleaned || 'diagram';
}

export function downloadProject(file: ProjectFile): void {
  const blob = new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${safeDownloadName(file.name)}.diagram.json`;
  // Some browsers only follow a link that is in the page.
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
