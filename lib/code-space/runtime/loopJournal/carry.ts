import type { ChatMessage } from '@/lib/agent/providers';
import { keepUserMessages } from '../compactionEngine';
import { journalDigest } from './journal';
import { loadJournal, saveCarry } from './store';

/**
 * What a compaction must not lose: the loop journal's last rounds, the open tasks, and the person's own messages word for word.
 * It is saved to disk before the thread is summarised, and the summary carries it on.
 */
export async function carryForCompaction(sessionId: string | undefined, openTasks: string, messages: readonly ChatMessage[]): Promise<string> {
  const journal = sessionId ? await loadJournal(sessionId) : null;
  const parts: string[] = [];
  const digest = journal ? journalDigest(journal, 5) : '';
  if (digest) parts.push(digest);
  if (openTasks.trim()) parts.push(`Open tasks, as they stand:\n${openTasks.trim()}`);
  const person = messages.filter((message) => message.role === 'user' && !message.harness && typeof message.content === 'string').map((message) => message.content as string);
  const corrections = keepUserMessages(person);
  if (corrections.length) parts.push(`The person's messages in this conversation, word for word:\n${corrections.join('\n---\n')}`);
  const text = parts.join('\n\n');
  if (sessionId && text) await saveCarry(sessionId, text);
  return text;
}
