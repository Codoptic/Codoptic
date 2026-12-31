/**
 * Request ids this window sent, in two kinds. An applied change is already on the screen, so its echo is ignored. Server work
 * (planning, pictures, exports) changes the film on the server, so its echo reloads the film quietly. Any other change from
 * outside this window reloads the film and says so.
 */
const applied = new Set<string>();
const serverWork = new Set<string>();

export function markOwnRequest(requestId: string): void {
  applied.add(requestId);
}

export function markServerWork(requestId: string): void {
  serverWork.add(requestId);
}

export function isOwnRequest(requestId: string): boolean {
  return applied.has(requestId);
}

export function isServerWork(requestId: string): boolean {
  return serverWork.has(requestId);
}

/** A change made by a clip or picture job on the server: its request id is the job's, prefixed by its kind. The page shows that job, so its echo is quiet. */
export function isJobWork(requestId: string): boolean {
  return /^(clip|still)-/.test(requestId);
}
