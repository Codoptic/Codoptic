import { processShared } from '@/lib/processShared';
import { checkAnswer, fieldsOf, type QuestionField } from '@/lib/code-space/runtime/mcp/serverQuestion';

/**
 * A server's question to the person, answered in a chat channel. Each chat (one Tic, one channel) has a queue: only the first open
 * question takes the next message, so two questions from two jobs each get their own answer, in the order they were asked. A reply
 * that does not fit the question is an ordinary message, and the question stays open. "skip" declines, "stop" cancels. Nothing here
 * calls a model: the question's words go only to the chat.
 */

export type Channel = 'telegram' | 'slack' | 'whatsapp' | 'email';
export type QuestionOutcome = { action: 'accept'; content: Record<string, string | number | boolean> } | { action: 'decline' } | { action: 'cancel' };

interface Open {
  id: number;
  key: string;
  server: string;
  message: string;
  fields: QuestionField[];
  send: (text: string) => Promise<boolean>;
  resolve: (outcome: QuestionOutcome) => void;
  settled: boolean;
}

const queues = processShared('tic.serverQuestions', () => new Map<string, Open[]>());
let nextId = 1;

const keyOf = (ticId: string, channel: Channel): string => `${ticId}\u0000${channel}`;

/** The question's text for the chat: the server's words as plain text, the choices numbered, and what to reply. */
export function promptFor(server: string, message: string, fields: QuestionField[]): string {
  const head = `${server} asks: ${message}`;
  if (fields.length === 0) return `${head}\nReply with skip, or stop.`;
  if (fields.length > 1) return `${head}\nThis form has ${fields.length} fields. Open Tic to answer it.`;
  const [field] = fields;
  if (!field) return head;
  if (field.kind === 'choice') return `${head}\n${field.options.map((option, index) => `${index + 1}. ${option}`).join('\n')}\nReply with the number or the name, or skip.`;
  if (field.kind === 'yesno') return `${head}\nReply yes or no, or skip.`;
  if (field.kind === 'number') return `${head}\nReply with a number, or skip.`;
  return `${head}\nReply with your answer, or skip.`;
}

function announce(chat: Open[]): void {
  const next = chat[0];
  if (!next) return;
  void next.send(promptFor(next.server, next.message, next.fields)).catch(() => false);
}

function settle(open: Open, outcome: QuestionOutcome): void {
  if (open.settled) return;
  open.settled = true;
  open.resolve(outcome);
  for (const [key, chat] of queues) {
    const index = chat.indexOf(open);
    if (index < 0) continue;
    chat.splice(index, 1);
    if (chat.length === 0) queues.delete(key);
    else if (index === 0) announce(chat);
  }
}

/**
 * Asks the person in a chat. Resolves once the question is answered, skipped, stopped, or ended (the call ended, the server closed,
 * or Codoptic restarted). A question with no channel (no chat to ask in) is declined at once. A question with more than one field is
 * not answered in a chat: it waits for Tic, and is then ended by the call or a stop.
 */
export function askInChat(request: { ticId: string; channel: Channel; server: string; message: string; fields: QuestionField[]; signal?: AbortSignal }, send: (text: string) => Promise<boolean>): Promise<QuestionOutcome> {
  return new Promise<QuestionOutcome>((resolve) => {
    const key = keyOf(request.ticId, request.channel);
    const open: Open = { id: nextId++, key, server: request.server, message: request.message, fields: request.fields, send, resolve, settled: false };
    const chat = queues.get(key) ?? [];
    chat.push(open);
    queues.set(key, chat);
    if (request.signal) {
      // The call ended: the chat is told in plain words, once.
      const ended = () => endOne(open, 'the call ended');
      if (request.signal.aborted) ended();
      else request.signal.addEventListener('abort', ended, { once: true });
    }
    if (chat.length === 1) announce(chat);
  });
}

export type ChatReply =
  | { kind: 'none' }
  | { kind: 'ordinary' }
  | { kind: 'answered'; reply: string }
  | { kind: 'stopped' };

/** The person's message in this chat, checked against the question it answers. Only the first open question takes it. */
export function replyInChat(ticId: string, channel: Channel, text: string): ChatReply {
  const chat = queues.get(keyOf(ticId, channel));
  const open = chat?.[0];
  if (!open) return { kind: 'none' };
  const word = text.trim();
  if (/^skip$/i.test(word)) {
    settle(open, { action: 'decline' });
    return { kind: 'answered', reply: `Skipped. ${open.server} was told there is no answer.` };
  }
  if (/^stop$/i.test(word)) {
    settle(open, { action: 'cancel' });
    return { kind: 'stopped' };
  }
  if (open.fields.length > 1) return { kind: 'answered', reply: `Open Tic to answer ${open.server}: its question has more than one field.` };
  if (open.fields.length === 0) return { kind: 'ordinary' };
  const [field] = open.fields;
  if (!field) return { kind: 'ordinary' };
  const value = valueOf(field, word);
  if (value === undefined) return { kind: 'ordinary' };
  const checked = checkAnswer(open.fields, { [field.name]: value });
  if (!checked.ok) return { kind: 'ordinary' };
  settle(open, { action: 'accept', content: checked.content });
  return { kind: 'answered', reply: `Sent your answer to ${open.server}.` };
}

/** The value a reply gives for one field, or undefined when the reply does not fit the field. */
function valueOf(field: QuestionField, word: string): unknown {
  if (field.kind === 'yesno') {
    if (/^(yes|y)$/i.test(word)) return true;
    if (/^(no|n)$/i.test(word)) return false;
    return undefined;
  }
  if (field.kind === 'choice') {
    if (/^\d+$/.test(word)) {
      const index = Number(word) - 1;
      return index >= 0 && index < field.options.length ? field.options[index] : undefined;
    }
    return field.options.find((option) => option.toLowerCase() === word.toLowerCase());
  }
  if (field.kind === 'number') return /^-?\d+(\.\d+)?$/.test(word) ? Number(word) : undefined;
  return word;
}

/** Ends one question with plain words in its chat, once. */
function endOne(open: Open, reason: string): void {
  if (open.settled) return;
  void open.send(`${open.server}'s question ended: ${reason}.`).catch(() => false);
  settle(open, { action: 'cancel' });
}

/** Ends every open question in a chat (or in all chats of one Tic), each once: the reason is sent to the chat in plain words. */
export function endQuestions(ticId: string | null, reason: string): number {
  let ended = 0;
  for (const [key, chat] of [...queues]) {
    if (ticId !== null && !key.startsWith(`${ticId}\u0000`)) continue;
    for (const open of [...chat]) {
      ended += 1;
      endOne(open, reason);
    }
  }
  return ended;
}

/** For tests and restart: how many questions are open in a chat, or in all. */
export function openQuestions(ticId?: string, channel?: Channel): number {
  let count = 0;
  for (const [key, chat] of queues) {
    if (ticId !== undefined && !key.startsWith(`${ticId}\u0000`)) continue;
    if (channel !== undefined && !key.endsWith(`\u0000${channel}`)) continue;
    count += chat.length;
  }
  return count;
}

/** Whether a server's form is a question a chat can answer at all: refused forms (a password or key) are not asked. */
export function chatCanAnswer(schema: unknown): boolean {
  const fields = fieldsOf(schema);
  return !('refused' in fields) && (fields as { fields: QuestionField[] }).fields.length <= 1;
}
