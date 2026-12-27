'use client';

/** Unsaved text of one file, kept for this browser tab so a reload or a locked phone does not lose it. */

interface Draft { text: string; hash: string }
const key = (projectId: string, path: string) => `codoptic.file-draft:${projectId}:${path}`;

export function draftOf(projectId: string, path: string): Draft | null {
  try {
    const value = sessionStorage.getItem(key(projectId, path));
    return value ? (JSON.parse(value) as Draft) : null;
  } catch {
    return null;
  }
}

export function saveDraft(projectId: string, path: string, draft: Draft): void {
  try {
    sessionStorage.setItem(key(projectId, path), JSON.stringify(draft));
  } catch {
    // Full or blocked storage: the text stays in the editor, only the safety copy is lost.
  }
}

export function clearDraft(projectId: string, path: string): void {
  try {
    sessionStorage.removeItem(key(projectId, path));
  } catch {
    // Nothing to clear.
  }
}
