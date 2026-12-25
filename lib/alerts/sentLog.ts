import { promises as fs } from 'node:fs';
import path from 'node:path';
import { redactSecretText } from '@/lib/security/secrets';
import { writeFileAtomic } from '@/lib/code-space/runtime/atomicWrite';
import { processShared } from '@/lib/processShared';
import { alertsFolder } from './settings';

/** One message that left this Mac or came back, so "sent" and "never sent" can be told apart. Titles only: never the words of a reply, nor the code that lets one act. */
export interface SentEntry {
  at: number;
  by: 'email' | 'ntfy';
  what: string;
  ok: boolean;
  /** What the mail or ntfy server said. */
  answer: string;
}

const KEEP = 20;
const file = () => path.join(alertsFolder(), 'sent.json');
const state = processShared('alerts.sent', () => ({ writing: Promise.resolve() }));

export async function readSent(): Promise<SentEntry[]> {
  try {
    const saved = JSON.parse(await fs.readFile(file(), 'utf8')) as unknown;
    return Array.isArray(saved) ? (saved as SentEntry[]).filter((item) => typeof item?.at === 'number' && typeof item.what === 'string').slice(0, KEEP) : [];
  } catch {
    return [];
  }
}

export function noteSent(entry: Omit<SentEntry, 'at'>): Promise<void> {
  const next: SentEntry = { ...entry, at: Date.now(), what: redactSecretText(entry.what.replace(/\s*\[Codoptic [^\]]*\]/g, '')).slice(0, 200), answer: redactSecretText(entry.answer).replace(/\s+/g, ' ').slice(0, 200) };
  state.writing = state.writing.then(async () => {
    await fs.mkdir(alertsFolder(), { recursive: true, mode: 0o700 });
    await writeFileAtomic(file(), JSON.stringify([next, ...(await readSent())].slice(0, KEEP)), 0o600);
  }).catch((error: unknown) => console.error('[alerts] the list of sent messages was not saved', error instanceof Error ? error.message : error));
  return state.writing;
}

/** Runs one send and writes down how it went. The error still reaches the caller. */
export async function recorded(by: SentEntry['by'], what: string, send: () => Promise<string>): Promise<void> {
  try {
    await noteSent({ by, what, ok: true, answer: await send() });
  } catch (error) {
    await noteSent({ by, what, ok: false, answer: error instanceof Error ? error.message : 'It could not be sent.' });
    throw error;
  }
}
