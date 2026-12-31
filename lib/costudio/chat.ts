/**
 * The film chat, kept on this Mac beside the film (chat.json in the film's folder), so a reload, a second window or a closed
 * window loses nothing. The person's line is saved when a turn starts and the agent's answer when it ends, including a stopped
 * or failed one. The words the agent is still writing live only in this process (the live turn), and they are not saved until
 * the turn ends.
 */
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { promises as fs } from 'node:fs';
import { processShared } from '@/lib/processShared';
import type { ChatMessage } from '@/lib/agent/providers/types';
import { writeFileAtomic } from '@/lib/code-space/runtime/atomicWrite';
import { chatFileOf, PROJECT_ID, readProject } from './store';

export const CHAT_LINES_KEPT = 200;
export const HISTORY_TURNS = 6;
export const HISTORY_CHARS = 1500;

export type ChatWho = 'person' | 'agent';
export type ChatEnd = 'done' | 'stopped' | 'error';
export interface ChatTool { name: string; ok: boolean; summary: string }
export interface ChatLine { id: string; who: ChatWho; text: string; at: number; tools?: ChatTool[]; end?: ChatEnd }
export interface ChatState { lines: ChatLine[]; running: boolean; latest: string | null }

interface Live { abort: AbortController; latest: string | null }

const live = processShared('costudio.chatLive', () => new Map<string, Live>());
const bus = processShared('costudio.chatBus', () => new EventEmitter());
const queues = processShared('costudio.chatQueues', () => new Map<string, Promise<unknown>>());

/** Runs one change to a film's chat after the one before it, so two saves never overwrite each other. */
function serial<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const next = (queues.get(id) ?? Promise.resolve()).catch(() => undefined).then(fn);
  queues.set(id, next);
  return next;
}

export async function readChat(id: string): Promise<ChatLine[]> {
  if (!PROJECT_ID.test(id)) return [];
  try {
    const parsed = JSON.parse(await fs.readFile(chatFileOf(id), 'utf8')) as { lines?: unknown };
    return Array.isArray(parsed.lines) ? (parsed.lines as ChatLine[]) : [];
  } catch {
    return [];
  }
}

/** Adds one line to the film's chat. Returns null when the film is gone, so a trashed film is not written back. */
export function appendChatLine(id: string, line: { who: ChatWho; text: string; tools?: ChatTool[]; end?: ChatEnd }): Promise<ChatLine | null> {
  if (!PROJECT_ID.test(id)) return Promise.resolve(null);
  return serial(id, async () => {
    if (!(await readProject(id))) return null;
    const saved: ChatLine = { id: randomBytes(6).toString('hex'), at: Date.now(), ...line };
    const lines = [...(await readChat(id)), saved].slice(-CHAT_LINES_KEPT);
    await writeFileAtomic(chatFileOf(id), `${JSON.stringify({ lines }, null, 2)}\n`, 0o600);
    return saved;
  });
}

/** The last few lines with words in them, as the messages the agent reads before the new one. */
export function historyMessages(lines: ChatLine[]): ChatMessage[] {
  return lines
    .filter((l) => l.text.trim().length > 0)
    .slice(-HISTORY_TURNS)
    .map((l) => ({ role: l.who === 'person' ? 'user' : 'assistant', content: l.text.slice(0, HISTORY_CHARS) }) as ChatMessage);
}

export function startLive(id: string, abort: AbortController): void {
  live.set(id, { abort, latest: null });
  publishChat(id);
}

export function noteTool(id: string, tool: ChatTool): void {
  const turn = live.get(id);
  if (turn) turn.latest = tool.summary;
  publishChat(id);
}

export function endLive(id: string): void {
  live.delete(id);
  publishChat(id);
}

/** The latest tool line of the turn running on this film, or null when none runs. */
export function liveOf(id: string): { latest: string | null } | null {
  const turn = live.get(id);
  return turn ? { latest: turn.latest } : null;
}

/** Stops the turn running on this film, if one does. Returns whether one did. */
export function stopLive(id: string): boolean {
  const turn = live.get(id);
  if (!turn) return false;
  turn.abort.abort();
  return true;
}

export async function chatState(id: string): Promise<ChatState> {
  const turn = liveOf(id);
  return { lines: await readChat(id), running: turn !== null, latest: turn?.latest ?? null };
}

/** Calls `listener` when the film's chat changes, so a window can read it again. Returns the way to stop listening. */
export function onChatChange(id: string, listener: () => void): () => void {
  const name = `chat:${id}`;
  bus.on(name, listener);
  return () => bus.off(name, listener);
}

export function publishChat(id: string): void {
  bus.emit(`chat:${id}`);
}

export interface TurnRecord {
  /** The earlier lines, as the messages the agent reads before the new one. Read before the person's line is saved. */
  history: ChatMessage[];
  observe(event: { type: string; [key: string]: unknown }): void;
  finish(): Promise<void>;
}

/**
 * Saves the person's line for a turn and marks the turn live. Feed each event of the turn to `observe`, then call `finish`
 * once, whatever the outcome, to save the agent's answer. A turn that ends with no answer is saved as an error.
 */
export async function recordTurn(id: string, message: string, abort: AbortController): Promise<TurnRecord> {
  const history = historyMessages(await readChat(id));
  await appendChatLine(id, { who: 'person', text: message });
  startLive(id, abort);
  const tools: ChatTool[] = [];
  let end: ChatEnd | undefined;
  let text = '';
  let problem = '';
  let finished = false;
  return {
    history,
    observe(event) {
      if (event.type === 'tool') {
        const tool: ChatTool = { name: String(event.name ?? ''), ok: event.ok !== false, summary: String(event.summary ?? '') };
        tools.push(tool);
        noteTool(id, tool);
      } else if (event.type === 'done') {
        end = event.reason === 'stopped' ? 'stopped' : event.reason === 'error' ? 'error' : 'done';
        text = [String(event.text ?? '').trim(), end === 'done' ? '' : String(event.message ?? '')].filter(Boolean).join('\n\n');
        if (end === 'error' && !text) text = 'The agent stopped.';
      } else if (event.type === 'error') {
        problem = String(event.message ?? 'The agent stopped.');
      }
    },
    async finish() {
      if (finished) return;
      finished = true;
      const saved = end
        ? { text: text || (end === 'stopped' ? '' : 'The agent stopped.') }
        : { text: problem || 'The agent stopped before it answered.' };
      await appendChatLine(id, { who: 'agent', text: saved.text, tools, end: end ?? 'error' });
      endLive(id);
    },
  };
}
