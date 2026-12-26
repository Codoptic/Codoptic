import type { FeedItem } from '@/lib/remote/types';

/** The short version of a run: what the agent said, what changed and what was checked. The steps in between are left out. */
export function brief(items: FeedItem[]): FeedItem[] {
  const out: FeedItem[] = [];
  /** Where the changes since the agent last said something begin. One file is one line there, however often it was edited. */
  let from = 0;
  for (const item of items) {
    if (item.kind === 'steps') continue;
    if (item.kind === 'file') {
      const at = out.findIndex((known, index) => index >= from && known.kind === 'file' && known.text === item.text);
      if (at < 0) out.push(item);
      else {
        const known = out[at]!;
        out[at] = { ...known, added: (known.added ?? 0) + (item.added ?? 0), removed: (known.removed ?? 0) + (item.removed ?? 0), detail: [known.detail, item.detail].filter(Boolean).join('\n') };
      }
      continue;
    }
    if (item.kind === 'check') {
      // The same check run again: only how it stands now.
      const at = out.findIndex((known, index) => index >= from && known.kind === 'check' && known.text === item.text);
      if (at >= 0) out.splice(at, 1);
    } else from = out.length + 1;
    out.push(item);
  }
  return out;
}

/** What is happening right now, in a few words. Null when nothing is. */
export function doing(items: FeedItem[]): string | null {
  for (let at = items.length - 1; at >= 0; at--) {
    const item = items[at]!;
    if (item.kind === 'steps') return item.steps?.findLast((step) => step.state === 'running')?.label ?? item.text;
    if (item.kind === 'file') return `Changing ${item.text.split('/').pop()}`;
    if (item.kind === 'check') return `Checked: ${item.text}`;
    if (item.kind === 'end') return null;
  }
  return null;
}

export interface LineRef { line: number; text: string }

/** For each line of a unified diff, the line of the file it stands on. A removed line has the place it was taken from. */
export function lineNumbers(diff: string): Array<LineRef | null> {
  let next = 0;
  return diff.split('\n').map((text) => {
    const head = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(text);
    if (head) {
      next = Number(head[1]);
      return null;
    }
    if (!next || /^(---|\+\+\+|diff |index |\\)/.test(text)) return null;
    return { line: text.startsWith('-') ? next : next++, text: text.slice(1) };
  });
}

export interface Comment { path: string; line?: number; code?: string; text: string }

export function commentMessage(comments: Comment[]): string {
  const lines = comments.map((comment, index) => `${index + 1}. ${comment.path}${comment.line ? `, line ${comment.line}` : ''}${comment.code?.trim() ? `: \`${comment.code.trim().slice(0, 160).replace(/`/g, "'")}\`` : ''}\n${comment.text}`);
  return `My comments on your changes. Deal with each one, then tell me what you did about it.\n\n${lines.join('\n\n')}`;
}
