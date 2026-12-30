/**
 * A job's progress in the chat it came from: one message for the job, edited in place as it goes and ending in its result. Only a
 * chat with a registered port (Telegram, Slack) edits; every other chat gets the start and the result as ordinary messages, which
 * jobs.ts sends. Edits are kept apart by the app's gap, and the newest line is always shown once the gap has passed.
 */
import { shared } from './shared';
import type { ReplyTo } from './types';

/** What the app needs to show one job's message: the job (its Stop button), its thread, and whether the job is still going. */
export interface ProgressOptions { thread?: string; jobId: string; live: boolean }

export interface ProgressPort {
  /** Its smallest gap between two edits of one message, so the app's own limits are not hit. */
  gapMs: number;
  /** Sends the job's message, with a Stop button where the app has one. */
  send(target: string, text: string, options: ProgressOptions): Promise<string | undefined>;
  /** Changes it in place. Once the job is no longer live, its buttons go. */
  edit(target: string, ref: string, text: string, options: ProgressOptions): Promise<boolean>;
}

interface Shown {
  channel: ReplyTo;
  thread?: string;
  ref: string;
  lastAt: number;
  pending?: string;
  timer?: ReturnType<typeof setTimeout>;
}

const ports = shared('jobProgress.ports', () => new Map<string, ProgressPort>());
const shown = shared('jobProgress.shown', () => new Map<string, Shown>());

/** A chat app that can edit a message registers its port for one Tic. */
export function registerProgressPort(channel: ReplyTo['channel'], ticId: string, port: ProgressPort): void {
  ports.set(`${channel}:${ticId}`, port);
}

/** The one line a person reads about a job: what it is doing now, and how to stop it. */
export function progressWords(name: string, line: string): string {
  return `${name}: ${line.replace(/\.?$/u, '.')} Say “stop ${name}” to stop it.`;
}

/** Sends the job's one message. False when this chat cannot edit, so the caller sends the start as an ordinary message. */
export async function startProgress(ticId: string, jobId: string, channel: ReplyTo, thread: string | undefined, text: string): Promise<boolean> {
  const port = ports.get(`${channel.channel}:${ticId}`);
  if (!port) return false;
  const ref = await port.send(channel.target, text, { ...(thread ? { thread } : {}), jobId, live: true }).catch(() => undefined);
  if (!ref) return false;
  shown.set(jobId, { channel, ...(thread ? { thread } : {}), ref, lastAt: Date.now() });
  return true;
}

async function editNow(ticId: string, jobId: string, text: string, live = true): Promise<boolean> {
  const item = shown.get(jobId);
  const port = item ? ports.get(`${item.channel.channel}:${ticId}`) : undefined;
  if (!item || !port) return false;
  item.lastAt = Date.now();
  item.pending = undefined;
  if (item.timer) clearTimeout(item.timer);
  item.timer = undefined;
  return port.edit(item.channel.target, item.ref, text, { ...(item.thread ? { thread: item.thread } : {}), jobId, live }).catch(() => false);
}

/** Shows a new line in the job's message, or holds it until the app's gap has passed. False when the job has no message. */
export async function showProgress(ticId: string, jobId: string, text: string): Promise<boolean> {
  const item = shown.get(jobId);
  const port = item ? ports.get(`${item.channel.channel}:${ticId}`) : undefined;
  if (!item || !port) return false;
  const wait = item.lastAt + port.gapMs - Date.now();
  if (wait <= 0) return editNow(ticId, jobId, text);
  item.pending = text;
  if (!item.timer) item.timer = setTimeout(() => { void editNow(ticId, jobId, shown.get(jobId)?.pending ?? text); }, wait);
  return true;
}

/** The job's last words: its message is edited to the result now. False when the message could not be edited. */
export async function finishProgress(ticId: string, jobId: string, text: string): Promise<boolean> {
  if (!shown.has(jobId)) return false;
  const edited = await editNow(ticId, jobId, text, false);
  shown.delete(jobId);
  return edited;
}
