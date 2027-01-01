import { processShared } from '@/lib/processShared';
import { checkAnswer, fieldsOf, type QuestionField } from '@/lib/code-space/runtime/mcp/serverQuestion';

/**
 * A server's question to the person. Two places take one:
 * - a chat channel (Telegram, WhatsApp, Slack, email) for a single-field question, in a queue per chat: the first open question is shown,
 *   and only it takes the next reply;
 * - the Tic screen, for a question with several fields, and for any question from a run with no chat (a scheduled job). These wait
 *   there and do not hold up the chat.
 *
 * Answering in a chat: a number, a choice or yes/no may be sent directly. Free text takes a message only when the message replies to the
 * question (it quotes it) or starts with "answer:". A bare yes or no goes to the question asked last; when an approval and a question were
 * asked within the same minute, Tic asks which one and does neither. An approval is never given by a yes that could mean a question.
 * "skip" declines, "stop" cancels. The server's words reach the chat as plain text, under the app's own prefix, at most 600 characters,
 * and a question that asks for a password, code, token, card or bank number is refused. Nothing here calls a model.
 */

export type Channel = 'telegram' | 'slack' | 'whatsapp' | 'email';
export type QuestionOutcome = { action: 'accept'; content: Record<string, string | number | boolean> } | { action: 'decline' } | { action: 'cancel' };

/** An approval waiting in this Tic, with when it was asked: it competes with a question for a bare yes or no. */
export interface ApprovalAsked { id: string; preview: string; at: number }
/** What a chat message is about: the text it quotes (a reply link), and the approvals waiting for an answer. */
export interface ChatContext { quoted?: string; approvals?: ApprovalAsked[] }

export const QUESTION_CHARS = 600;
/** Two things asked within this many milliseconds are "the same minute": a bare answer then could mean either. */
export const SAME_MINUTE_MS = 60_000;
/** Words that always name a secret, and words that name one only in some company ("token" in "design tokens" is not a secret). */
const SECRET_ASK = [
  /\b(passwords?|passwd|passcodes?|passphrases?|passwort|kennwort|mot de passe|contrase(?:ñ|n)a|cvv|cvc|iban|bsb|ssn)(?![a-z])/i,
  /\b(api|access|secret|private|recovery|licen[cs]e|encryption)[ -]?(keys?|phrases?)\b/i,
  /\b(access|auth|authentication|api|bearer|bot|refresh|session|login|personal|security)[ -]?tokens?\b/i,
  /\b(client|app|shared|api|oauth)[ -]secrets?\b/i,
  /\b(enter|paste|type|provide|send|give|share|confirm|what(?:'s| is)|need)\b[^.?!]{0,20}\b(your|the|a|my)\s+(tokens?|secrets?|pins?|otp)\b(?!\s+(to|of|on|for)\b)/i,
  /\b(your|card|bank|account)\s+pins?\b/i,
  /\b(verification|one[- ]time|security|2fa|mfa|two[- ]factor|authenticator|log-?in|sign-?in|confirmation|sms|backup|recovery|\d[- ]?digit)[ -]?(pass)?codes?\b/i,
  /\bcodes?\b[^.?!]{0,30}\b(sent|texted|e?mailed|sms|authenticator)\b|\b(sent|texted|e?mailed)\b[^.?!]{0,30}\bcodes?\b/i,
  /\b(credit|debit|bank|payment)[ -]cards?\b|\bcard (numbers?|details)\b|\bbank (accounts?|details)\b|\b(account|routing|social security|tax file) numbers?\b|\bsort codes?\b|\bsocial security\b/i,
];

interface Open {
  id: number;
  key: string;
  server: string;
  message: string;
  fields: QuestionField[];
  prompt: string;
  askedAt: number;
  send: (text: string) => Promise<boolean>;
  resolve: (outcome: QuestionOutcome) => void;
  settled: boolean;
}

const queues = processShared('tic.serverQuestions', () => new Map<string, Open[]>());
const screens = processShared('tic.serverQuestions.screen', () => new Map<string, Open[]>());
let nextId = 1;

const keyOf = (ticId: string, channel: Channel): string => `${ticId}\u0000${channel}`;

/** Whether the words ask for a secret: refused, and never put to the person. */
export function asksForSecret(text: string): boolean {
  return SECRET_ASK.some((rule) => rule.test(text));
}

/** The server's words as plain text: control characters removed, at most QUESTION_CHARS long. */
export function plainQuestion(message: string): string {
  const clean = message.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
  return clean.length > QUESTION_CHARS ? `${clean.slice(0, QUESTION_CHARS - 1)}…` : clean;
}

/** The line a chat shows for a question: the app's name as the prefix, then the app's words. */
export function headOf(server: string, message: string): string {
  return `The app ${server} asks (this goes to ${server}): ${plainQuestion(message)}`;
}

/** The question's text for the chat: the server's words as plain text, the choices numbered, and what to reply. */
export function promptFor(server: string, message: string, fields: QuestionField[], channel: Channel = 'telegram'): string {
  const head = headOf(server, message);
  if (fields.length === 0) return `${head}\nReply skip or stop.`;
  if (fields.length > 1) return `${head}\nThis question has ${fields.length} fields. Answer it in Tic on this Mac.`;
  const [field] = fields;
  if (!field) return head;
  if (field.kind === 'choice') return `${head}\n${field.options.map((option, index) => `${index + 1}. ${option}`).join('\n')}\nReply with the number or the name, or skip.`;
  if (field.kind === 'yesno') return `${head}\nReply yes or no, or skip.`;
  if (field.kind === 'number') return `${head}\nReply with a number, or skip.`;
  // Only Telegram and WhatsApp hand over the message a reply quotes.
  const how = channel === 'telegram' || channel === 'whatsapp' ? 'reply to this message or start with "answer:"' : 'start with "answer:"';
  return `${head}\nTo answer in words, ${how}. Or skip.`;
}

function announce(chat: Open[]): void {
  const next = chat[0];
  if (!next) return;
  void next.send(next.prompt).catch(() => false);
}

function settle(open: Open, outcome: QuestionOutcome): void {
  if (open.settled) return;
  open.settled = true;
  open.resolve(outcome);
  for (const map of [queues, screens]) {
    for (const [key, chat] of map) {
      const index = chat.indexOf(open);
      if (index < 0) continue;
      chat.splice(index, 1);
      if (chat.length === 0) map.delete(key);
      else if (index === 0 && map === queues) announce(chat);
    }
  }
}

/** The text a chat gets when a question is refused, so the person knows why nothing was asked. */
const refusedNote = (server: string): string => `${server} asked for a password, code, token, card or bank number, so Tic did not put that question to you. Enter it in the tool server settings instead.`;

/**
 * Asks the person. A single-field question from a run in a chat goes to that chat's queue; any other goes to the Tic screen, which
 * holds it until it is answered, skipped, stopped or ended. A question that asks for a secret is refused and never shown.
 * Resolves once answered, skipped, stopped or ended (the call ended, the server closed, or Codoptic restarted).
 */
export function askInChat(request: { ticId: string; channel: Channel | null; server: string; message: string; fields: QuestionField[]; signal?: AbortSignal }, send: (text: string) => Promise<boolean>): Promise<QuestionOutcome> {
  return new Promise<QuestionOutcome>((resolve) => {
    if (asksForSecret(request.message)) {
      void send(refusedNote(request.server)).catch(() => false);
      resolve({ action: 'decline' });
      return;
    }
    const toChat = request.channel !== null && request.fields.length <= 1;
    const key = toChat ? keyOf(request.ticId, request.channel as Channel) : request.ticId;
    const prompt = promptFor(request.server, request.message, request.fields, request.channel ?? undefined);
    const open: Open = { id: nextId++, key, server: request.server, message: request.message, fields: request.fields, prompt, askedAt: Date.now(), send: toChat ? send : async () => false, resolve, settled: false };
    const map = toChat ? queues : screens;
    const chat = map.get(key) ?? [];
    chat.push(open);
    map.set(key, chat);
    if (request.signal) {
      // The call ended: the question ends, and the chat is told in plain words, once.
      const ended = () => endOne(open, 'the call ended');
      if (request.signal.aborted) ended();
      else request.signal.addEventListener('abort', ended, { once: true });
    }
    if (toChat) {
      if (chat.length === 1) announce(chat);
    } else if (request.channel !== null) {
      // A question that went to the screen tells the chat where it waits, once.
      void send(`${request.server} asked a question with ${request.fields.length} fields. It waits in Tic on this Mac.`).catch(() => false);
    }
  });
}

export type ChatReply =
  | { kind: 'none' }
  | { kind: 'ordinary' }
  | { kind: 'answered'; reply: string }
  | { kind: 'stopped' };

const BARE_ANSWER = /^(yes|y|no|n|skip)$/i;
/** A message that answers the question directly, with no reply link or "answer:": skip, a number, a choice, or yes or no for a yes/no field. Free text never does. */
function isBare(open: Open, word: string): boolean {
  if (/^skip$/i.test(word)) return true;
  const [field] = open.fields;
  if (open.fields.length === 0) return BARE_ANSWER.test(word);
  if (open.fields.length !== 1 || !field || field.kind === 'text') return false;
  return valueOf(field, word) !== undefined;
}
/** The colon is needed: "answer the email from Sam" is a job for Tic, and its words must not go to an app. */
const ANSWER_PREFIX = /^answer\s*:\s*/i;

/** The question a reply is about, from the text it quotes: the question's own prompt line must be in the quote. */
function quoted(chat: Open[], text: string | undefined): Open | undefined {
  if (!text) return undefined;
  return chat.find((open) => text.includes(headOf(open.server, open.message)));
}

/**
 * The person's message in this chat, checked against the question it answers. A reply that quotes a question goes to that question;
 * otherwise the question shown first takes a bare answer or an "answer:" message. Stop always cancels the question shown first.
 */
export function replyInChat(ticId: string, channel: Channel, text: string, context: ChatContext = {}): ChatReply {
  const chat = queues.get(keyOf(ticId, channel)) ?? [];
  const head = chat[0];
  const word = text.trim();
  // "Yes." and "Work!" are as plain as "yes" and "Work".
  const bare = word.replace(/[.!]+$/, '');
  if (/^stop$/i.test(word) && head) {
    settle(head, { action: 'cancel' });
    return { kind: 'stopped' };
  }
  if (!head) return { kind: 'none' };
  const approvals = context.approvals ?? [];
  // A reply that quotes an approval is left to the approval: a question never answers it.
  if (context.quoted && approvals.some((item) => context.quoted?.includes(item.preview))) return { kind: 'ordinary' };
  const lastApproval = approvals.reduce<ApprovalAsked | undefined>((latest, item) => (!latest || item.at > latest.at ? item : latest), undefined);
  let target: Open | undefined;
  let rest = word;
  let direct = false;
  const reply = quoted(chat, context.quoted);
  if (reply) {
    target = reply;
  } else if (context.quoted) {
    // Quoting something that is not a question here: an ordinary message.
    return { kind: 'ordinary' };
  } else if (ANSWER_PREFIX.test(word)) {
    target = head;
    rest = word.replace(ANSWER_PREFIX, '').trim();
  } else if (isBare(head, bare)) {
    rest = bare;
    if (lastApproval && Math.abs(lastApproval.at - head.askedAt) < SAME_MINUTE_MS) {
      return { kind: 'answered', reply: `Which one do you mean: ${head.server}'s question, or the approval waiting for your yes? For the question, start with "answer:". For the approval, use its own words or button.` };
    }
    // An approval asked after the question is the last thing asked: a bare yes or no does not give it, and does not answer the question.
    if (lastApproval && lastApproval.at > head.askedAt) return { kind: 'ordinary' };
    target = head;
    direct = true;
  } else {
    return { kind: 'ordinary' };
  }
  if (!target) return { kind: 'ordinary' };
  if (/^skip$/i.test(rest)) {
    settle(target, { action: 'decline' });
    return { kind: 'answered', reply: `Skipped. ${target.server} was told there is no answer.` };
  }
  if (target.fields.length === 0) return direct ? { kind: 'ordinary' } : { kind: 'answered', reply: `${target.server} asks for no answer. Reply skip or stop.` };
  const [field] = target.fields;
  if (!field) return { kind: 'ordinary' };
  if (rest === '') return { kind: 'answered', reply: `Type your answer after "answer:" for ${target.server}, or skip.` };
  const value = valueOf(field, rest);
  if (value === undefined) {
    if (direct) return { kind: 'ordinary' };
    return { kind: 'answered', reply: `That does not fit what ${target.server} asks. Reply with ${field.kind === 'number' ? 'a number' : 'the number or the name'}, or skip.` };
  }
  const checked = checkAnswer(target.fields, { [field.name]: value });
  if (!checked.ok) return direct ? { kind: 'ordinary' } : { kind: 'answered', reply: `That does not fit what ${target.server} asks. Try again, or skip.` };
  settle(target, { action: 'accept', content: checked.content });
  return { kind: 'answered', reply: `Sent your answer to ${target.server}.` };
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

/** Ends one question with plain words in its chat, once. A screen question is ended without a chat message. */
function endOne(open: Open, reason: string): void {
  if (open.settled) return;
  void open.send(`${open.server}'s question ended: ${reason}.`).catch(() => false);
  settle(open, { action: 'cancel' });
}

/** Ends every open question in a chat (or in all chats of one Tic), each once: the reason is sent to the chat in plain words. */
export function endQuestions(ticId: string | null, reason: string): number {
  let ended = 0;
  for (const map of [queues, screens]) {
    for (const [key, chat] of [...map]) {
      if (ticId !== null && key !== ticId && !key.startsWith(`${ticId}\u0000`)) continue;
      for (const open of [...chat]) {
        ended += 1;
        endOne(open, reason);
      }
    }
  }
  return ended;
}

/** The questions waiting on the Tic screen for one Tic: what the screen shows and answers. */
export function screenQuestions(ticId: string): { id: number; server: string; prompt: string; fields: QuestionField[]; at: number }[] {
  return (screens.get(ticId) ?? []).map((open) => ({ id: open.id, server: open.server, prompt: headOf(open.server, open.message), fields: open.fields, at: open.askedAt }));
}

/** The screen's answer to a question: values are checked against the question's fields, and a value that does not fit is refused. */
export function answerOnScreen(ticId: string, id: number, outcome: { action: 'accept'; values: Record<string, unknown> } | { action: 'decline' } | { action: 'cancel' }): { ok: true } | { ok: false; why: string } {
  const open = (screens.get(ticId) ?? []).find((item) => item.id === id);
  if (!open) return { ok: false, why: 'That question is no longer open.' };
  if (outcome.action === 'accept') {
    const checked = checkAnswer(open.fields, outcome.values);
    if (!checked.ok) return { ok: false, why: 'One of the answers does not fit the question.' };
    settle(open, { action: 'accept', content: checked.content });
    return { ok: true };
  }
  settle(open, { action: outcome.action === 'decline' ? 'decline' : 'cancel' });
  return { ok: true };
}

/** For tests and restart: how many questions are open in a chat, on the screen, or in all. */
export function openQuestions(ticId?: string, channel?: Channel): number {
  let count = 0;
  for (const [key, chat] of queues) {
    if (ticId !== undefined && !key.startsWith(`${ticId}\u0000`)) continue;
    if (channel !== undefined && !key.endsWith(`\u0000${channel}`)) continue;
    count += chat.length;
  }
  if (channel === undefined) {
    for (const [key, chat] of screens) {
      if (ticId !== undefined && key !== ticId) continue;
      count += chat.length;
    }
  }
  return count;
}

/** Whether a server's form is a question a chat can answer at all: refused forms (a password or key) are not asked. */
export function chatCanAnswer(schema: unknown): boolean {
  const fields = fieldsOf(schema);
  return !('refused' in fields) && (fields as { fields: QuestionField[] }).fields.length <= 1;
}
