/**
 * The request ids this window sent. A change that comes back with one of them is this window's own, so it is not taken as
 * another window's change. Shared by the film hook and the screens that start planning, pictures and exports.
 */
const sent = new Set<string>();

export function markOwnRequest(requestId: string): void {
  sent.add(requestId);
}

export function isOwnRequest(requestId: string): boolean {
  return sent.has(requestId);
}
