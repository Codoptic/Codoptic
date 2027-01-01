/**
 * The person's conversations, read from the one saved thread. A conversation ends when the person starts fresh or after a
 * long silence (the same rule the model uses), so the list and the model always agree about where one begins.
 */
import { splitAttachedText } from '@/components/tic/attachFormat';
import { IDLE_MS } from './context';
import type { Entry } from './types';

export const TITLE_MAX = 60;
export const PAST_MAX = 30;

export interface PastConversation {
  /** The id of the conversation's first entry. */
  id: string;
  /** The person's first words, cut to 60 characters. */
  title: string;
  /** When its last entry was written. */
  at: number;
  /** Entries the screen shows. */
  count: number;
}

/** What the screens show: tool results stay on disk, and notes written for the model show their short form. */
export function visibleEntries(entries: readonly Entry[]): Entry[] {
  const out: Entry[] = [];
  // The background turn being read through (a check-in or routine).
  let away: Entry['via'];
  // The latest note about each request for a yes. An earlier one ("Waiting for your yes") is out of date once it is answered.
  const latest = new Map<string, Entry>();
  for (const entry of entries) if (entry.role === 'note' && entry.approvalId) latest.set(entry.approvalId, entry);
  for (const entry of entries) {
    if (entry.role === 'you' || entry.role === 'note') {
      const asked = isAwayAsk(entry);
      away = asked ? entry.via : undefined;
      // Tic's own instruction to itself is not something the person typed.
      if (asked) continue;
    }
    // A tool result that made files keeps its file cards: the picture or document is in the chat where it was made. So does one with a
    // card to press (connect an app, sign in again): Tic said "a Connect card is shown", and none was (1 January 2027).
    if (entry.role === 'tool') {
      if (entry.files?.length || entry.cards?.length || entry.appView) out.push(entry);
      // A failed action says so in the chat, in its own short words.
      if (!entry.files?.length && entry.failed && entry.shown) out.push({ ...entry, role: 'note', text: entry.shown });
      continue;
    }
    if (!(entry.shown ?? entry.text).trim()) continue;
    if (entry.role === 'note' && entry.approvalId && latest.get(entry.approvalId) !== entry) continue;
    // A reply made in the turn has no origin of its own. A check-in's are working notes: what it has to tell the person, like a
    // reminder or a digest, is written into the chat with its origin, and that always shows.
    const reply = entry.role === 'tic' && !entry.via;
    if (reply && away === 'checkin') continue;
    const shown = entry.shown ? { ...entry, text: entry.shown } : entry;
    out.push(reply && away ? { ...shown, via: away } : shown);
  }
  return out;
}

/** The words a background turn was started with. A failure note, or a note with its own shown words, is not one. */
function isAwayAsk(entry: Entry): boolean {
  return (entry.role === 'you' || entry.role === 'note') && (entry.via === 'checkin' || entry.via === 'routine' || entry.via === 'goal') && entry.shown === undefined && !entry.failed;
}

/** The thread cut into conversations, oldest first. The last one is the current conversation. */
export function conversationGroups(entries: readonly Entry[]): Entry[][] {
  const groups: Entry[][] = [];
  entries.forEach((entry, index) => {
    const previous = entries[index - 1];
    if (groups.length === 0 || entry.fresh || (previous && entry.at - previous.at > IDLE_MS)) groups.push([]);
    groups.at(-1)!.push(entry);
  });
  return groups;
}

/**
 * The thread without private chats. They are left out of history, search, learning and feedback. A private chat is one
 * that began with an incognito start (see startFresh) and runs until the next conversation begins.
 */
export function keptThread(entries: readonly Entry[]): Entry[] {
  return conversationGroups(entries).filter((group) => group[0]?.incognito !== true).flat();
}

/**
 * Splits off the private chats that have ended: every private chat except the newest conversation. The newest one is never
 * dropped, so the one on screen stays until the person starts another.
 */
export function dropEndedPrivate(entries: readonly Entry[]): { kept: Entry[]; dropped: Entry[] } {
  const groups = conversationGroups(entries);
  const kept: Entry[] = [];
  const dropped: Entry[] = [];
  groups.forEach((group, index) => {
    const ended = group[0]?.incognito === true && index < groups.length - 1;
    (ended ? dropped : kept).push(...group);
  });
  return { kept, dropped };
}

/** Past conversations (not the current one), newest first, with empty ones left out. Private chats are never listed. */
export function pastConversations(entries: readonly Entry[]): PastConversation[] {
  return conversationGroups(entries)
    .slice(0, -1)
    .filter((group) => group[0]?.incognito !== true)
    .map((group) => {
      const shown = visibleEntries(group);
      // A message with files is kept as a note, so it is found by its files as well: what the person typed names it.
      const first = group.find((entry) => !isAwayAsk(entry) && (entry.role === 'you' || (entry.role === 'note' && splitAttachedText(entry.text).attached)));
      const words = first ? splitAttachedText(first.text) : undefined;
      return {
        id: group[0]!.id,
        title: (words?.words.trim() || words?.files[0]?.name || 'Earlier conversation').slice(0, TITLE_MAX),
        at: group.at(-1)!.at,
        count: shown.length,
      };
    })
    .filter((item) => item.count > 0)
    .reverse()
    .slice(0, PAST_MAX);
}

/** The shown entries of any conversation in the thread, by its id; null when no conversation has that id. */
export function conversationEntries(entries: readonly Entry[], id: string): Entry[] | null {
  const group = conversationGroups(entries).find((item) => item[0]?.id === id);
  // A private chat cannot be opened from history, even by its id.
  return group && group[0]?.incognito !== true ? visibleEntries(group) : null;
}
