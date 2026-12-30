/**
 * The conversation each folder was left on, kept in this browser only. When a folder is opened again, its last
 * conversation comes back; with none left, the start screen shows. A blocked or full store keeps nothing, and the
 * newest conversation in the folder is used instead.
 */

const KEY = 'codoptic:last-conversation';

export interface ConversationRef { id: string; projectId: string | null; updatedAt: number; archived: boolean }

export function readLastConversations(store: Storage | undefined): Record<string, string> {
  if (!store) return {};
  try {
    const parsed = JSON.parse(store.getItem(KEY) ?? '{}') as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
  } catch {
    return {};
  }
}

/** Notes which conversation is open in a folder, so opening the folder again returns to it. */
export function rememberConversation(projectId: string, sessionId: string, store: Storage | undefined): void {
  if (!store) return;
  try {
    store.setItem(KEY, JSON.stringify({ ...readLastConversations(store), [projectId]: sessionId }));
  } catch {
    // Nothing kept: the newest conversation in the folder is used instead.
  }
}

/** The conversation to open for a folder: the one left open there if it still exists, else the newest one there. */
export function lastConversationOf(projectId: string, sessions: ReadonlyArray<ConversationRef>, store: Storage | undefined): string | null {
  const inFolder = sessions.filter((session) => session.projectId === projectId && !session.archived);
  const remembered = readLastConversations(store)[projectId];
  if (remembered && inFolder.some((session) => session.id === remembered)) return remembered;
  const newest = [...inFolder].sort((a, b) => b.updatedAt - a.updatedAt)[0];
  return newest?.id ?? null;
}
