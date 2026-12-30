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

export interface MakeDocumentOutcome {
  text: string;
  failed?: boolean;
  files?: { path: string; mime: string; name: string }[];
}

export const MAKE_DOCUMENT_DESCRIPTION =
  'Make or change a PowerPoint deck, Word report, Excel sheet or poster. action "create" writes a new file from `document`; "change" replaces one page (`page` number, `replacement`) of a file made earlier by name; "check" tests `document` and writes nothing. A document has kind (deck, report, poster or sheet), title, theme (plain, editorial, night, field or signal), and either pages (each with title and blocks) or sheets. Block types: heading, text, bullets (items), table (header, rows), chart (kind bar, line or pie; categories; series with values), image (path to a PNG or JPEG, alt), quote (text, by), stat (value, label). Sheet cells are text, numbers, or {"formula": "SUM(B2:B5)"}. Charts in a Word report appear as a data table.';

export const MAKE_DOCUMENT_SPEC = {
  name: 'make_document',
  description: MAKE_DOCUMENT_DESCRIPTION,
  inputSchema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['create', 'change', 'check'], description: 'create, change or check.' },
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
