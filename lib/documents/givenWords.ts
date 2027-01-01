/**
 * What a run was given, as text, for the figure check (givenFigures.ts). The person's own words, and the text of every tool
 * result the run has read. A make_document result is the model's own file, so it is left out unless it read a file the person
 * gave, and the model's own words are never given. Pure: the callers pass their messages in.
 */
import type { ChatMessage } from '@/lib/agent/providers/types';
import type { Entry } from '@/lib/tic/types';
import type { GivenWords } from './givenFigures';
import { personsWords } from '@/lib/code-space/clarificationAnswers';

const MAKE_DOCUMENT = 'make_document';

/** A make_document result counts as given only for a read of a file the person has. Other results always count. */
function countsAsGiven(name: string | undefined, action: string | undefined): boolean {
  return name !== MAKE_DOCUMENT || action === 'read';
}

/** For the Code and the document-run loop: a list of messages, with the person's own words optionally passed in. */
export function givenOfMessages(messages: readonly ChatMessage[], personSaid?: readonly string[]): GivenWords {
  const callOf = new Map<string, { name: string; action?: string }>();
  for (const message of messages) {
    for (const call of message.toolCalls ?? []) callOf.set(call.id, { name: call.name, action: typeof call.input?.action === 'string' ? call.input.action : undefined });
  }
  const all: string[] = [];
  const person: string[] = [];
  for (const message of messages) {
    if (message.role === 'user') {
      // A wake, a run's note or a restart note is not the person's words, and a comment inside it is not a given fact.
      const own = personsWords([message.content]);
      all.push(...own);
      if (!message.harness) person.push(...own);
    } else if (message.role === 'tool') {
      for (const result of message.toolResults ?? []) {
        const call = callOf.get(result.toolCallId);
        if (countsAsGiven(call?.name, call?.action)) all.push(result.content);
      }
    }
  }
  return { all: all.join('\n'), person: (personSaid ? [...personSaid] : person).join('\n') };
}

/** For Tic: the conversation's entries. The person's words (not other people's mail) and the results of tools that read. */
export function givenOfEntries(entries: readonly Entry[]): GivenWords {
  const callOf = new Map<string, { name: string; action?: string }>();
  for (const entry of entries) {
    for (const call of entry.toolCalls ?? []) callOf.set(call.id, { name: call.name, action: typeof call.input?.action === 'string' ? call.input.action : undefined });
  }
  const all: string[] = [];
  const person: string[] = [];
  for (const entry of entries) {
    if (entry.role === 'you') {
      all.push(entry.text);
      if (!entry.untrusted) person.push(entry.text);
    } else if (entry.role === 'tool') {
      const call = entry.toolCallId ? callOf.get(entry.toolCallId) : undefined;
      if (countsAsGiven(entry.toolName ?? call?.name, call?.action)) all.push(entry.text);
    }
  }
  return { all: all.join('\n'), person: person.join('\n') };
}
