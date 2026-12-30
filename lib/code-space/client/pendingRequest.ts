/**
 * A request that Codesign hands to Code Space: the project folder it was written into, and the words for the message box.
 * It is kept in this browser for a few minutes, so Code Space opens on the project with the request ready, and is never sent.
 */

export interface PendingRequest {
  projectPath: string;
  request: string;
  createdAt: number;
}

const KEY = 'codoptic:pending-request';
/** A pending request older than this is dropped, so an old hand-off is not put into a later conversation. */
export const PENDING_MAX_AGE_MS = 10 * 60 * 1000;
const REQUEST_LIMIT = 4000;

export function storePendingRequest(store: Storage | undefined, projectPath: string, request: string, now: number): boolean {
  if (!store || !projectPath.trim()) return false;
  const value: PendingRequest = { projectPath, request: request.slice(0, REQUEST_LIMIT), createdAt: now };
  try {
    store.setItem(KEY, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

/** Reads and clears the pending request. Anything malformed, or too old, is cleared and nothing is returned. */
export function takePendingRequest(store: Storage | undefined, now: number): PendingRequest | null {
  if (!store) return null;
  let raw: string | null = null;
  try {
    raw = store.getItem(KEY);
    store.removeItem(KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PendingRequest>;
    if (typeof parsed.projectPath !== 'string' || typeof parsed.request !== 'string' || typeof parsed.createdAt !== 'number') return null;
    if (now - parsed.createdAt > PENDING_MAX_AGE_MS || now < parsed.createdAt - 60_000) return null;
    return { projectPath: parsed.projectPath, request: parsed.request, createdAt: parsed.createdAt };
  } catch {
    return null;
  }
}
