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
  return entries
    .filter((entry) => entry.role !== 'tool' && (entry.shown ?? entry.text).trim())
    .map((entry) => (entry.shown ? { ...entry, text: entry.shown } : entry));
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

/** Past conversations (not the current one), newest first, with empty ones left out. */
export function pastConversations(entries: readonly Entry[]): PastConversation[] {
  return conversationGroups(entries)
    .slice(0, -1)
    .map((group) => {
      const shown = visibleEntries(group);
      // A message with files is kept as a note, so it is found by its files as well: what the person typed names it.
      const first = group.find((entry) => entry.role === 'you' || (entry.role === 'note' && splitAttachedText(entry.text).attached));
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
  return group ? visibleEntries(group) : null;
}
