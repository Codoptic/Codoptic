/**
 * Teams through Microsoft Graph: chats (Chat.Read, ChatMessage.Send) and channels (ChannelMessage.Read.All, which an administrator must
 * consent to; checked on learn.microsoft.com permissions reference, 24 December 2026). Messages are HTML written by others: they become
 * text, untrusted. Channels sit behind their own switch (scopes.ts).
 */
import { GRAPH, call, callJson, pages, safeId, type Resolved, type Session } from './client';
import { htmlToText } from './html';

export interface ChatSummary { id: string; topic: string; type: string; updated: string; members: string[] }
export interface TeamMessage { from: string; date: string; text: string; hiddenLeftOut: number }

const who = (m: Record<string, unknown>): string => {
  const user = (m.from as { user?: { displayName?: string } } | undefined)?.user;
  return user?.displayName ?? '';
};

export async function listChats(r: Resolved, s: Session): Promise<ChatSummary[]> {
  // Members are expanded so a chat with no topic can be named by the people in it.
  const { items } = await pages(r, s, `${GRAPH}/me/chats?$top=20&$expand=members&$select=id,topic,chatType,lastUpdatedDateTime`, {}, 1);
  return items.map(toChat);
}

const toChat = (c: Record<string, unknown>): ChatSummary => ({
  id: String(c.id ?? ''),
  topic: String(c.topic ?? ''),
  type: String(c.chatType ?? ''),
  updated: String(c.lastUpdatedDateTime ?? ''),
  members: Array.isArray(c.members) ? (c.members as Array<{ displayName?: unknown }>).map((m) => String(m.displayName ?? '')).filter(Boolean) : [],
});

/** One chat by its id, with its members: the name behind an id the person is asked about. */
export async function oneChat(r: Resolved, s: Session, chatId: string): Promise<ChatSummary> {
  return toChat(await callJson(r, s, `${GRAPH}/chats/${safeId(chatId, 'chat id')}?$expand=members`));
}

/** The latest messages of one chat, as text. System messages (members joined) are not listed. */
export async function chatMessages(r: Resolved, s: Session, chatId: string, max: number): Promise<TeamMessage[]> {
  const { items } = await pages(r, s, `${GRAPH}/chats/${safeId(chatId, 'chat id')}/messages?$top=${max}`, {}, 1);
  return items.filter((m) => m.messageType === undefined || m.messageType === 'message').map(toMessage);
}

function toMessage(m: Record<string, unknown>): TeamMessage {
  const body = (m.body ?? {}) as { contentType?: string; content?: string };
  const converted = body.contentType?.toLowerCase() === 'html' ? htmlToText(body.content ?? '') : { text: body.content ?? '', hiddenLeftOut: 0 };
  return { from: who(m), date: String(m.createdDateTime ?? ''), text: converted.text, hiddenLeftOut: converted.hiddenLeftOut };
}

/** Sends a plain-text message to a chat. Sent once; a send that may have gone is not repeated. */
export async function sendChat(r: Resolved, s: Session, chatId: string, text: string): Promise<void> {
  await call(r, s, `${GRAPH}/chats/${safeId(chatId, 'chat id')}/messages`, { method: 'POST', json: { body: { contentType: 'text', content: text } } });
}

export async function listChannels(r: Resolved, s: Session, teamId: string): Promise<Array<{ id: string; name: string }>> {
  const { items } = await pages(r, s, `${GRAPH}/teams/${safeId(teamId, 'team id')}/channels`, {}, 1);
  return items.map((c) => ({ id: String(c.id ?? ''), name: String(c.displayName ?? '') }));
}

export async function channelMessages(r: Resolved, s: Session, teamId: string, channelId: string, max: number): Promise<TeamMessage[]> {
  const url = `${GRAPH}/teams/${safeId(teamId, 'team id')}/channels/${safeId(channelId, 'channel id')}/messages?$top=${max}`;
  const { items } = await pages(r, s, url, {}, 1);
  return items.filter((m) => m.messageType === undefined || m.messageType === 'message').map(toMessage);
}

