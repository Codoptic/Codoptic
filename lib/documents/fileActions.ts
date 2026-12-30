/**
 * The `read` and `edit` actions of make_document, for both Tic and Code Space. Paths are checked here: a file must be
 * inside the folder the agent works in, a link is not followed out of it, and files that look like they hold passwords
 * or keys are refused, the same as the agents' other file reads. Read text is framed as data.
 */
import { lstat, stat } from 'node:fs/promises';
import path from 'node:path';
import { isSecretFilePath } from '@/lib/code-space/runtime/repoMap';
import { applyDocumentEdits, type EditOutcome } from './edit';
import { frameDocumentText, readDocumentFile, type ReadRequest } from './read/index';
import { MAX_FILE_BYTES } from './office/package';
import { convertTextFile, officeToPdf } from './convert';

export const SECRET_REFUSAL = 'That looks like a file with passwords or keys in it, so it will not be read.';

export type FileActionResult = { text: string; failed?: boolean; private?: boolean; untrusted?: boolean; files?: { path: string; mime: string; name: string }[]; read?: string };

/** The absolute path of a file inside `folder`, or a reason it is not allowed. */
export async function insideFolder(folder: string, rel: unknown): Promise<{ ok: true; file: string; name: string } | { ok: false; why: string }> {
  const raw = typeof rel === 'string' ? rel.trim() : '';
  if (!raw) return { ok: false, why: 'Give the file name inside the folder.' };
  if (raw.includes('\0') || path.isAbsolute(raw) || raw.startsWith('~') || raw.startsWith('\\') || /^[a-z]:/i.test(raw)) return { ok: false, why: 'Use a path inside the folder, not a full path.' };
  const parts = raw.split(/[\\/]+/).filter((part) => part && part !== '.');
  if (!parts.length || parts.some((part) => part === '..')) return { ok: false, why: 'Paths inside the folder cannot use "..".' };
  if (parts[0] === '.versions') return { ok: false, why: '.versions holds old copies and cannot be used directly.' };
  if (isSecretFilePath(parts.join('/'))) return { ok: false, why: SECRET_REFUSAL };
  const file = path.join(folder, ...parts);
  // No part of the path may be a link, even one that points inside the folder: a link can point out later.
  let current = folder;
  for (const part of parts) {
    current = path.join(current, part);
    const info = await lstat(current).catch(() => null);
    if (info?.isSymbolicLink()) return { ok: false, why: 'That is a link, and links are not followed.' };
    if (!info) break;
  }
  return { ok: true, file, name: parts.join('/') };
}

function readRequestOf(input: Record<string, unknown>): ReadRequest {
  return {
    sheet: typeof input.sheet === 'string' ? input.sheet : undefined,
    range: typeof input.range === 'string' ? input.range : undefined,
    pages: typeof input.pages === 'string' ? input.pages : typeof input.pages === 'number' ? String(input.pages) : undefined,
  };
}

/** The read action: the text of a Word, PowerPoint, Excel or PDF file, framed as data and marked private. */
export async function readAction(input: Record<string, unknown>, folder: string): Promise<FileActionResult> {
  const located = await insideFolder(folder, input.path);
  if (!located.ok) return { text: located.why, failed: true };
  const info = await stat(located.file).catch(() => null);
  if (!info || !info.isFile()) return { text: `There is no file called ${located.name} in the folder.`, failed: true };
  if (info.size > MAX_FILE_BYTES) return { text: `${located.name} is larger than ${MAX_FILE_BYTES >> 20} MB, so it cannot be read here.`, failed: true };
  const out = await readDocumentFile(located.file, readRequestOf(input));
  if (!out.ok) return { text: out.reason, failed: true };
  return { text: frameDocumentText(out, located.name), private: true, untrusted: true, read: located.file };
}

/** The edit action: applies the operations and saves a new file beside the original. */
export async function editAction(input: Record<string, unknown>, folder: string): Promise<FileActionResult & { outcome?: EditOutcome }> {
  const located = await insideFolder(folder, input.path ?? input.name);
  if (!located.ok) return { text: located.why, failed: true };
  const outcome = await applyDocumentEdits(located.file, { ops: input.ops, track: input.track === true });
  if (!outcome.ok) return { text: outcome.reason, failed: true };
  const lines = outcome.changes.map((c) => `- ${c}`);
  const problems = outcome.problems.length ? ` Formula errors to fix: ${outcome.problems.map((p) => `${p.sheet}!${p.ref} ${p.formula} gives ${p.problem}`).join('; ')}.` : '';
  const pages = outcome.pages ? ` Pages: ${outcome.pages.before} before, ${outcome.pages.after} after.` : '';
  const notes = outcome.notes.length ? ` ${outcome.notes.join(' ')}` : '';
  const looks = outcome.libreOffice ? '' : ' LibreOffice is not installed, so formulas and page counts were not checked.';
  return {
    text: `Saved ${outcome.name}; the original is unchanged.\n${lines.join('\n')}${problems}${pages}${notes}${looks}`,
    files: [{ path: outcome.path, mime: mimeOf(outcome.kind), name: outcome.name }],
    outcome,
  };
}

/** The convert action: Markdown to Word, CSV to Excel, or Word, PowerPoint and Excel to PDF. The source is never changed. */
export async function convertAction(input: Record<string, unknown>, folder: string): Promise<FileActionResult> {
  const located = await insideFolder(folder, input.path);
  if (!located.ok) return { text: located.why, failed: true };
  const ext = path.extname(located.file).toLowerCase();
  if (ext === '.md' || ext === '.markdown' || ext === '.csv') {
    const made = await convertTextFile(located.file, folder);
    if (!made.ok) return { text: made.reason, failed: true };
    const kind = made.kind === 'docx' ? 'Word report' : 'workbook';
    return { text: `Made ${made.name}, a ${kind} from ${located.name}. The source is unchanged.`, files: [{ path: made.path, mime: mimeOf(made.kind), name: made.name }] };
  }
  const pdf = await officeToPdf(located.file, folder);
  if (!pdf.ok) return { text: pdf.reason, failed: true };
  const pages = pdf.pages ? ` (${pdf.pages} page${pdf.pages === 1 ? '' : 's'})` : '';
  return { text: `Made ${pdf.name}${pages} from ${located.name}. The original is unchanged.`, files: [{ path: pdf.path, mime: 'application/pdf', name: pdf.name }] };
}

export function mimeOf(kind: 'docx' | 'pptx' | 'xlsx'): string {
  return kind === 'docx'
    ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    : kind === 'pptx'
      ? 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
      : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
}
