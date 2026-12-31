/**
 * The person's export: their memories and the current conversation, as one Markdown file they own. It is built from
 * what the screen shows, after the secret redaction the caller applies. It holds no settings, tokens or accounts.
 * Words written by someone other than the person (mail, pages, files, other people's messages) are marked as such.
 */
import type { Entry, MemoryItem } from './types';

export interface ExportInput {
  name: string;
  exportedAt: Date;
  memory: readonly MemoryItem[];
  /** The current conversation, as shown on screen. */
  entries: readonly Entry[];
  /** The current conversation is a private chat, so it is left out. */
  privateChat: boolean;
}

const DATE = { day: 'numeric', month: 'short', year: 'numeric' } as const;
const TIME = { hour: 'numeric', minute: '2-digit' } as const;

const when = (at: number): string => {
  const date = new Date(at);
  return `${date.toLocaleDateString('en-AU', DATE)}, ${date.toLocaleTimeString('en-AU', TIME)}`;
};

/** Each line of a message is quoted, so a heading inside a message cannot break the file's own structure. */
const quoted = (text: string): string => text.trim().split('\n').map((line) => `> ${line}`).join('\n');

/** Where a memory came from, in the person's words. Words from outside are named as such. */
export function memorySource(item: MemoryItem): string {
  if (item.origin === 'you') return 'You told Tic';
  if (item.origin === 'outside') return 'From outside: Tic read this in words someone else wrote';
  return item.private ? 'Tic noted this from your mail, messages or files' : 'Tic noted this from a conversation';
}

/** Only the facts that hold now: one that a newer fact replaced is history, and is left out of the export. */
function memorySection(memory: readonly MemoryItem[]): string[] {
  const current = memory.filter((item) => !item.replacedBy);
  if (current.length === 0) return ['Nothing is remembered yet.'];
  return current.flatMap((item, index) => [
    `### Memory ${index + 1}`,
    '',
    quoted(item.text),
    '',
    `- Source: ${memorySource(item)}`,
    `- Written: ${when(item.at)}`,
    ...(item.origin === 'outside' ? ['- Not kept: Tic ignores it until you keep it.'] : []),
    ...(item.private ? ['- Only read on the Mac that holds it.'] : []),
    '',
  ]);
}

function conversationSection(entries: readonly Entry[], privateChat: boolean): string[] {
  if (privateChat) return ['The current chat is private, so it is not in this export.'];
  const messages = entries.filter((entry) => (entry.role === 'you' || entry.role === 'tic' || entry.role === 'note') && (entry.shown ?? entry.text).trim());
  if (messages.length === 0) return ['There is no conversation to export yet.'];
  return messages.flatMap((entry) => {
    const who = entry.role === 'you' ? 'You' : entry.role === 'tic' ? 'Tic' : 'Note';
    const lines = [`### ${who}, ${when(entry.at)}`, ''];
    if (entry.untrusted) lines.push('*From outside: these words were written by someone other than you.*', '');
    if (entry.role === 'note') lines.push(`*${entry.text.trim().replace(/\*/g, '')}*`, '');
    else lines.push(quoted(entry.text), '');
    return lines;
  });
}

/** The whole export as Markdown. Memories first, then the current conversation, oldest first. */
export function exportMarkdown(input: ExportInput): string {
  const head = [
    `# ${input.name}: export`,
    '',
    `Exported ${when(input.exportedAt.getTime())} from Codoptic. Words marked "From outside" were written by someone other than you.`,
    '',
  ];
  return [
    ...head,
    '## Memories',
    '',
    ...memorySection(input.memory),
    '## Current conversation',
    '',
    ...conversationSection(input.entries, input.privateChat),
  ].join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}

/** A file name the browser can save: the Tic's name and the date, nothing else. */
export function exportFileName(name: string, now: Date): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'tic';
  const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  return `tic-${slug}-${day}.md`;
}
