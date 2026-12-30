/**
 * The make_document tool: create a file, change one page of a saved file, or check a document without writing it.
 * Small models get one tool with three actions and a plain content model. Returns the finished file in `files`, so
 * the chat or the channel sends it. Pure logic; the caller passes the folder and the Tic tool wrapper.
 */
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { createDocument, changePage, checkDocument, validateDocument, MIME, type FileKind } from './index';
import { drawPages } from './pagePictures';
import { THEME_NAMES } from './themes';
import { formulaSentence, workOutFormulas } from './recalculate';
import { convertAction, editAction, readAction } from './fileActions';

export interface MakeDocumentOutcome {
  text: string;
  failed?: boolean;
  private?: boolean;
  untrusted?: boolean;
  files?: { path: string; mime: string; name: string }[];
  /** For read: the full path of the file read. */
  read?: string;
}

export const MAKE_DOCUMENT_DESCRIPTION =
  'Make, read or change Office files. action "create" writes a new deck, report, poster or sheet from `document` (kind, title, theme, pages or sheets); "change" replaces one page of a file made earlier; "check" tests `document` and writes nothing. action "read" reads a Word, PowerPoint, Excel or PDF file (`path`; for a sheet, `sheet` and `range`). action "edit" applies `ops` to a file (`path`) and saves a new copy; action "convert" makes Word from .md, Excel from .csv, or PDF from Word, PowerPoint or Excel. Charts in a Word report appear as a data table.';

export const MAKE_DOCUMENT_SPEC = {
  name: 'make_document',
  description: MAKE_DOCUMENT_DESCRIPTION,
  inputSchema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['create', 'change', 'check', 'read', 'edit', 'convert'], description: 'create, change, check, read, edit or convert.' },
      path: { type: 'string', description: 'For read and edit: the file inside the folder.' },
      sheet: { type: 'string', description: 'For read: a sheet name.' },
      range: { type: 'string', description: 'For read: cells such as B2:F40 on that sheet.' },
      pages: { type: 'string', description: 'For read: PDF pages such as 3 or 2-5.' },
      ops: { type: 'array', description: 'For edit: operations, each with "op" and its fields.', items: { type: 'object' } },
      track: { type: 'boolean', description: 'For edit in Word: track changes as Codoptic.' },
      name: { type: 'string', description: 'File name without extension, for create. For change: the name of the file made earlier.' },
      document: { type: 'object', description: 'The whole document, for create or check.' },
      page: { type: 'number', description: 'For change: the page number to replace, counted from 1.' },
      replacement: { type: 'object', description: 'For change: the new page, with title and blocks.' },
    },
    required: ['action'],
    additionalProperties: false,
  },
};

const fail = (text: string): MakeDocumentOutcome => ({ text, failed: true });

export function describeAction(input: Record<string, unknown>): string {
  const action = String(input.action ?? '');
  const name = typeof input.name === 'string' ? input.name : 'a document';
  if (action === 'check') return 'Check a document without saving it.';
  if (action === 'read') return `Read ${String(input.path ?? 'a file')}.`;
  if (action === 'edit') return `Edit ${String(input.path ?? 'a file')} and save a copy; the original stays.`;
  if (action === 'convert') return `Convert ${String(input.path ?? 'a file')} into another kind of file.`;
  if (action === 'change') return `Change page ${String(input.page ?? '?')} of ${name}.`;
  return `Make a new file called ${name}.`;
}

/** Runs one action. `folder` is where new files go; a change only touches a file that already sits in it. */
/** Draws page one of a new file so the picture can go back with it. Injected in tests, which must not run Quick Look. */
export type FirstPagePreview = (file: string, outDir: string) => Promise<string | undefined>;

export const drawFirstPage: FirstPagePreview = async (file, outDir) => {
  const drawn = await drawPages(file, outDir, 1);
  return drawn.ok ? drawn.pictures[0] : undefined;
};

export async function runMakeDocument(input: Record<string, unknown>, folder: string, preview: FirstPagePreview = drawFirstPage): Promise<MakeDocumentOutcome> {
  const action = input.action;
  if (action === 'read') {
    const out = await readAction(input, folder);
    return { text: out.text, failed: out.failed, private: out.private, untrusted: out.untrusted, read: out.read };
  }
  if (action === 'edit') {
    const out = await editAction(input, folder);
    return { text: out.text, failed: out.failed, files: out.files };
  }
  if (action === 'convert') {
    const out = await convertAction(input, folder);
    return { text: out.text, failed: out.failed, files: out.files };
  }

  if (action === 'check') {
    const valid = validateDocument(input.document);
    if (!valid.ok) return fail(`The document needs fixing: ${valid.errors.join('; ')}`);
    const report = checkDocument(valid.document);
    if (report.ok) return { text: `Checks passed for ${valid.document.kind} "${valid.document.title}" (${report.numbers.pages || 'no'} pages, ${report.numbers.formulas} formulas, ${report.numbers.charts} charts). Nothing was saved.` };
    return fail(`Checks found: ${report.findings.map((f) => `${f.where}: ${f.detail}`).join('; ')}`);
  }

  if (action === 'create') {
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (!name) return fail('Give the file a name.');
    if (!input.document || typeof input.document !== 'object') return fail('Send the whole document in `document`.');
    const result = await createDocument(input.document, folder, name);
    if (!result.ok || !result.path || !result.kind) {
      const extra = result.report ? ` Fix these and try again: ${result.report.findings.map((f) => `${f.where}: ${f.detail}`).join('; ')}` : '';
      return fail(`The file was not made. ${(result.errors ?? []).join('; ')}${extra}`);
    }
    const formulas = result.kind === 'xlsx' ? formulaSentence(await workOutFormulas(result.path)) : '';
    const picture = await preview(result.path, path.join(folder, '.previews', path.basename(result.path))).catch(() => undefined);
    const files = [outcomeFile(result.path, result.kind), ...(picture ? [{ path: picture, mime: 'image/png', name: `${path.basename(result.path)} page 1.png` }] : [])];
    return { text: `Made ${path.basename(result.path)} with ${result.report?.numbers.pages ?? 0} pages. Checks passed.${formulas}${picture ? ' A picture of page 1 is attached.' : ''}`, files };
  }

  if (action === 'change') {
    const name = typeof input.name === 'string' ? path.basename(input.name) : '';
    const pageNumber = Number(input.page);
    if (!name || !Number.isInteger(pageNumber)) return fail('Name the file and the page number to change.');
    const file = path.join(folder, name);
    const exists = await readFile(`${file}.model.json`).then(() => true, () => false);
    if (!exists) return fail(`No document called ${name} was made in this folder.`);
    const result = await changePage(file, pageNumber, input.replacement);
    if (!result.ok || !result.path || !result.kind) return fail(`The page was not changed. ${(result.errors ?? []).join('; ')}`);
    return { text: `Changed page ${pageNumber}. Saved as ${path.basename(result.path)}; the first file is unchanged.`, files: [outcomeFile(result.path, result.kind)] };
  }

  return fail(`Unknown action. Use create, change or check. Themes: ${THEME_NAMES.join(', ')}.`);
}

function outcomeFile(filePath: string, kind: FileKind) {
  return { path: filePath, mime: MIME[kind], name: path.basename(filePath) };
}
