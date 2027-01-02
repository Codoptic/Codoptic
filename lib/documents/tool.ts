/**
 * The make_document tool: create a file, change one page of a saved file, or check a document without writing it.
 * Small models get one tool with three actions and a plain content model. Returns the finished file in `files`, so
 * the chat or the channel sends it. Pure logic; the caller passes the folder and the Tic tool wrapper.
 *
 * Look and fix: after a create or a change, the pages are drawn and measured. The reply names what is wrong on which
 * page and attaches the pictures of those pages. The agent fixes one page with `change`. Three looks at most per file.
 */
import { previewFolder, sidecarPath } from './sidecar';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { createDocument, changePage, checkDocument, validateDocument, MIME, type FileKind } from './index';
import { drawPages } from './pagePictures';
import { lookAtPicture, lookFindings, type LookFinding } from './look';
import { THEME_NAMES, themeFor } from './themes';
import { renderedFontFindings } from './renderedFonts';
import { candidateNames, documentFromCall, forgiveDocument, forgiveReplacement, textFault } from './forgiving';
import { letterRedirect } from './letterRedirect';
import { RECIPES, recipeOfFields, recipeToDocument } from './recipes';
import { formulaSentence, workOutFormulas } from './recalculate';
import { convertAction, editAction, readAction } from './fileActions';
import { figureGate, type OpenFigures } from './figureGate';
import type { GivenWords } from './givenFigures';
import { claimsNotGiven } from './claimGate';
import type { TurnStream } from '@/lib/codesign/agent/loop';
import { pagesAsked } from './pageCount';

export interface MakeDocumentOutcome {
  text: string;
  failed?: boolean;
  /** Set by read: the person's own file was read, so it is private. */
  private?: boolean;
  untrusted?: boolean;
  /** The finished file only, for the chat. */
  files?: { path: string; mime: string; name: string }[];
  /** Pictures of the drawn pages, for the model to look at. Never sent to the chat with the file. */
  pictures?: { path: string; mime: string; name: string }[];
  /** For read: the full path of the file read. */
  read?: string;
  /** The figures this file holds that the run was not given (none, once put right): the caller keeps the latest for each file. */
  unsourced?: OpenFigures;
}

/**
 * What the caller can add. `given` is what the run was given, for the figure check: left out, nothing is checked. `ask` is the run's
 * own model, for the claim check (claimGate.ts): left out, no claim is checked. `signal` is the run's stop signal.
 */
export interface MakeDocumentOptions {
  given?: () => GivenWords;
  ask?: TurnStream;
  signal?: AbortSignal;
}

/** The claims the run was not given, checked in the background so the file and its pictures do not wait for it. Nothing without a model. */
function claimsInBackground(value: unknown, given: GivenWords | undefined, options: MakeDocumentOptions): Promise<string[]> {
  if (!given || !options.ask) return Promise.resolve([]);
  return claimsNotGiven(value, given, options.ask, options.signal).catch((): string[] => []);
}

export const MAKE_DOCUMENT_DESCRIPTION =
  'Make or change a PowerPoint deck, Word report, Excel sheet or poster. action "create" writes a new file from `document`; "change" replaces one page (`page` number, `replacement`) of a file made earlier, by its name (with or without .docx); "check" tests `document` and writes nothing. action "read", "edit" and "convert" work on files the person has: read gives a Word, PowerPoint, Excel or PDF file’s text (`path`); edit applies `ops` and saves a copy; convert makes Word from .md, Excel from .csv, or PDF from Office files. A document has kind (deck, report, poster or sheet), title, theme (plain, editorial, night, field or signal), and either pages (each with title and blocks) or sheets. A report page shares the page before it unless the page sets newPage true, so set it on each page that should start a new page. When the person asks for a number of pages, write enough in each section from what they gave to make that many pages: sections share pages, and the reply says once when the count comes out short. Costs, dates, comparisons and lists of three or more facts go in a table block, not in a sentence, for example {"type": "table", "header": ["Item", "Cost"], "rows": [["Raised beds", "$7,200"]]}. Words go in a block\'s `text`. Block types: heading (text), text (text), bullets (items), table (header, rows), chart (kind bar, line or pie; categories; series with values), image (path to a PNG or JPEG, alt), quote (text, by), stat (value, label). A sheet has columns (a list of headers) and rows (lists of cells); a formula is written like SUM(B2:B4), without an equals sign. For a letter, brief, report, budget, minutes, invoice, quote or plan, send document.recipe with its named fields instead of pages: letter (from, to, date, subject, greeting, paragraphs, closing, signature, enclosed); brief (title, summary, facts of 3 to 5 with label and value, sections of 1 to 3, ask, contact); report (title, subtitle, summary, sections with heading and paragraphs, table, list, chart or quote, nextSteps); budget (title, columns with header and type text, number, money or percent, total true to total a column, rows); minutes (title, meeting, date, place, attendees, items with heading, discussion, decision, actions with action, owner, due, nextMeeting); invoice (title, number, date, dueDate, from, to, items with description, quantity, unitPrice, taxName, taxRate, payment, notes); quote (title, number, date, validUntil, from, to, scope, items as for invoice, taxRate, timeline, notIncluded); plan (title, owner, summary, goal, phases with name, dates, deliverables, risks with risk and handling, nextSteps). Totals and tax are worked out for you. Leave out any field you do not have; the reply then says what to check. After create or change the pages are looked at: if the reply names a page, fix that page with action "change". Do not make the file again to fix a page.';

/**
 * The document a call names, with a recipe turned into the model. A recipe is set as document.recipe (or a top-level
 * recipe): letter, brief, report or budget, each with its named fields. Other calls pass through unchanged.
 */
export function modelFromCall(input: Record<string, unknown>): { ok: true; value: unknown; checks?: string[] } | { ok: false; errors: string[] } {
  const raw = documentFromCall(input);
  const recipe = typeof input.recipe === 'string' ? input.recipe : undefined;
  if (typeof raw === 'string') return { ok: false, errors: [textFault(raw) ?? 'the document must be an object'] };
  if (typeof raw !== 'object' || raw === null) return { ok: true, value: raw };
  const named: Record<string, unknown> = { ...(raw as Record<string, unknown>), ...(recipe ? { recipe } : {}) };
  // A recipe sent as its fields instead of its name: the key inside names it ({ brief: { ... } }), or the kind does.
  if (typeof named.recipe === 'object' && named.recipe !== null && !Array.isArray(named.recipe)) {
    const sent = named.recipe as Record<string, unknown>;
    const key = RECIPES.find((name) => typeof sent[name] === 'object' && sent[name] !== null && !Array.isArray(sent[name]));
    const byKind = named.kind === 'sheet' ? 'budget' : named.kind === 'report' ? 'report' : undefined;
    const fields = key ? (sent[key] as Record<string, unknown>) : sent;
    const name = key ?? (typeof fields.recipe === 'string' ? fields.recipe : recipeOfFields(fields) ?? byKind);
    // The document's own title is the one the person will see; the recipe's fields fill the rest.
    if (name) Object.assign(named, fields, { recipe: name, title: named.title ?? fields.title });
  }
  // A report sent as its sections, with no pages and no recipe named, is the report recipe.
  // One with a brief's or a plan's own fields is that instead, so nothing sent with it is lost.
  if (named.recipe === undefined && named.kind === 'report' && !Array.isArray(named.pages) && Array.isArray(named.sections)) named.recipe = recipeOfFields(named) ?? 'report';
  if (typeof named.recipe !== 'string') return { ok: true, value: raw };
  const out = recipeToDocument(named);
  return out.ok ? { ok: true, value: out.document, checks: out.checks } : { ok: false, errors: out.errors };
}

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

/** The most looks at one file. After the third, the file is handed over with what is still open said plainly. */
export const MAX_LOOKS = 3;

const fail = (text: string): MakeDocumentOutcome => ({ text, failed: true });

/** Says which requested faces the render drew as something else. Empty when the render drew them as asked. */
async function fontsNote(file: string, outDir: string): Promise<string> {
  const theme = await readFile(sidecarPath(file, 'model'), 'utf8').then((t) => (JSON.parse(t) as { theme?: string }).theme ?? 'plain', () => 'plain');
  const faces = [...new Set([themeFor(theme as Parameters<typeof themeFor>[0]).fonts.heading, themeFor(theme as Parameters<typeof themeFor>[0]).fonts.body])];
  const pdf = await readFile(path.join(outDir, 'render.pdf')).catch(() => undefined);
  if (!pdf) return '';
  const subs = renderedFontFindings(pdf, faces);
  if (!subs.length) return '';
  return ` Fonts: the render drew ${subs.map((f) => `${f.requested} as ${f.found}`).join(', ')} on this machine; check the look in Word or PowerPoint.`;
}

/** The document kind saved beside a file: deck, report, sheet or poster. */
async function docKindOf(file: string): Promise<string> {
  return JSON.parse(await readFile(sidecarPath(file, 'model'), 'utf8')).kind as string;
}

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

/** Draws every page of a file to a picture. Injected in tests, which must not run LibreOffice. */
export interface PagePictureSet {
  pictures: string[];
  partial?: string;
}
export type PageLook = (file: string, outDir: string, expectedPages: number) => Promise<PagePictureSet>;

export const drawAllPages: PageLook = async (file, outDir) => {
  // The file's own pages are counted when it is drawn; the model's page count does not match a flowing report.
  const drawn = await drawPages(file, outDir);
  return { pictures: drawn.pictures, partial: drawn.partial };
};

/** The look count lives beside the file, so a change to a page continues the count of its file. */
async function looksSoFar(file: string): Promise<number> {
  try {
    const raw = JSON.parse(await readFile(sidecarPath(file, 'looks'), 'utf8')) as { looks?: unknown };
    return typeof raw.looks === 'number' ? raw.looks : 0;
  } catch {
    return 0;
  }
}

async function recordLooks(file: string, looks: number): Promise<void> {
  await writeFile(sidecarPath(file, 'looks'), JSON.stringify({ looks }));
}

interface LookReport {
  text: string;
  files: { path: string; mime: string; name: string }[];
  /** The pages that were drawn and looked at. 0 when the pages could not be drawn. */
  drawn: number;
}

/**
 * One sentence when a report draws with fewer pages than the person asked for. The first try asks for more words in each section;
 * a second try still short stands, and the reply says to give the real page count.
 */
function shortfallSentence(drawn: number, asked: number | undefined, retry: boolean): string {
  if (asked === undefined || drawn <= 0 || drawn >= asked) return '';
  const came = `The file came to ${drawn} ${drawn === 1 ? 'page' : 'pages'}, and ${asked} were asked for`;
  if (retry) return ` ${came}. Say the real page count, ${drawn}, to the person, not ${asked}.`;
  return ` ${came}: write more in each section from what the person gave (reasons, what each cost buys, options, risks, what the reader is asked to decide), without new facts.`;
}

/** The same for a deck, where one page is one slide, so both too few and too many are said. */
function slideCountSentence(drawn: number, asked: number | undefined, retry: boolean): string {
  if (asked === undefined || drawn <= 0 || drawn === asked) return '';
  const came = `The deck has ${drawn} ${drawn === 1 ? 'slide' : 'slides'}, and ${asked} were asked for`;
  if (retry) return ` ${came}. Say the real count, ${drawn}, to the person, not ${asked}.`;
  return drawn < asked ? ` ${came}: give one of the points they named its own slide, without new facts.` : ` ${came}: join slides that say little, and leave no fact out.`;
}

/** Draws and measures a saved file, and says in plain words what to fix. */
async function lookAt(file: string, docKind: string, expectedPages: number, folder: string, look: PageLook, countedAt: string, previous: number): Promise<LookReport> {
  const round = previous + 1;
  if (round > MAX_LOOKS) return { text: `This file has had ${MAX_LOOKS} looks already. Hand it over and say what is still open.`, files: [], drawn: 0 };
  const outDir = previewFolder(file);
  const drawn = await look(file, outDir, expectedPages).catch((err: unknown): PagePictureSet => ({ pictures: [], partial: String(err) }));
  // The count belongs to the file the person named, so every version of it shares one count.
  await recordLooks(countedAt, round);
  const base = path.basename(file);
  if (drawn.pictures.length === 0) {
    return { text: `The pages were not drawn, so they were not looked at (${drawn.partial ?? 'no picture was made'}). The file passed the checks.`, files: [], drawn: 0 };
  }
  const findings: { page: number; picture: string; finding: LookFinding }[] = [];
  for (const [i, picture] of drawn.pictures.entries()) {
    const measured = lookAtPicture(await readFile(picture));
    const measuredKind = (['deck', 'report', 'sheet', 'poster'].includes(docKind) ? docKind : 'report') as 'deck' | 'report' | 'sheet' | 'poster';
    const last = drawn.pictures.length > 1 && i === drawn.pictures.length - 1;
    for (const finding of lookFindings(i + 1, measured, measuredKind, measuredKind === 'deck', last)) findings.push({ page: i + 1, picture, finding });
  }
  const files = [{ path: drawn.pictures[0]!, mime: 'image/png', name: `${base} page 1.png` }];
  // The render's own font names: a substituted face is reported, since the look may differ from the file in Word or PowerPoint.
  const fontNote = await fontsNote(file, outDir);
  if (findings.length === 0) {
    const note = drawn.partial ? ` ${drawn.partial}` : '';
    return { text: `Look ${round} of ${MAX_LOOKS}: no empty lower areas or edge runs on the drawn pages.${note}${fontNote}`, files, drawn: drawn.pictures.length };
  }
  const flagged = [...new Set(findings.map((f) => f.page))];
  for (const page of flagged) {
    const picture = findings.find((f) => f.page === page)!.picture;
    if (page !== 1) files.push({ path: picture, mime: 'image/png', name: `${base} page ${page}.png` });
  }
  const list = findings.map((f) => `page ${f.page}: ${f.finding.detail}`).join('; ');
  const last = round === MAX_LOOKS ? ' This was the last look: hand the file over and say what is still open.' : ' Fix these with a change to each named page, then the file is looked at again.';
  return { text: `Look ${round} of ${MAX_LOOKS} found: ${list}.${last}${fontNote}`, files, drawn: drawn.pictures.length };
}

/**
 * The files made in one run, by name. A model that sends its document again to fix it means the same file, so the new one takes the
 * draft's place: a four-page report asked for once left seven files in the folder (31 Dec 2026).
 */
export type Drafts = Map<string, { path: string; content: string; checked?: boolean }>;

const draftKey = (name: string) => name.toLowerCase().replace(/\.(docx|pptx|xlsx|pdf)$/, '').replace(/[^\p{L}\p{N}]+/gu, '');

/**
 * What a file holds, to tell whether somebody changed it. Its modified time is not enough: an edit saved in the same few milliseconds, or
 * by a program that puts the old time back, looked untouched and was replaced.
 */
const contentMark = async (file: string): Promise<string> => createHash('sha256').update(await readFile(file)).digest('hex');

/** The draft this name would replace: only a file this same run made, and only while nobody has changed it since. */
async function draftOf(drafts: Drafts | undefined, name: string): Promise<string | undefined> {
  const draft = drafts?.get(draftKey(name));
  if (!draft) return undefined;
  return (await contentMark(draft.path).catch(() => undefined)) === draft.content ? draft.path : undefined;
}

/** Runs one action. `folder` is where new files go; a change only touches a file that already sits in it. */
export async function runMakeDocument(input: Record<string, unknown>, folder: string, look: PageLook = drawAllPages, drafts?: Drafts, options: MakeDocumentOptions = {}): Promise<MakeDocumentOutcome> {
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
    const model = modelFromCall(input);
    if (!model.ok) return fail(`The document needs fixing: ${model.errors.join('; ')}`);
    const valid = validateDocument(forgiveDocument(model.value));
    if (!valid.ok) return fail(`The document needs fixing: ${valid.errors.join('; ')}`);
    const report = checkDocument(valid.document);
    const notes = report.findings.filter((f) => f.check === 'title-claim' || f.check === 'repeated-title' || f.check === 'figures-in-text').map((f) => `${f.where}: ${f.detail}`);
    const advice = notes.length ? ` Also check: ${notes.join('; ')}.` : '';
    if (report.ok) return { text: `Checks passed for ${valid.document.kind} "${valid.document.title}" (${report.numbers.pages || 'no'} pages, ${report.numbers.formulas} formulas, ${report.numbers.charts} charts). Nothing was saved.${advice}` };
    return fail(`Checks found: ${report.findings.filter((f) => !['title-claim', 'repeated-title', 'figures-in-text'].includes(f.check)).map((f) => `${f.where}: ${f.detail}`).join('; ')}`);
  }

  if (action === 'create') {
    const titled = forgiveDocument(documentFromCall(input)) as { title?: unknown } | undefined;
    const name = [input.name, titled?.title].find((v): v is string => typeof v === 'string' && v.trim() !== '')?.trim() ?? '';
    if (!name) return fail('Give the file a name.');
    const redirect = letterRedirect(input, name);
    if (redirect) return fail(redirect);
    if (!input.document && !input.recipe) return fail('Send the whole document in `document`: an object with kind, title, theme and pages (or sheets), or a recipe such as letter with its fields.');
    const model = modelFromCall(input);
    if (!model.ok) return fail(`The document needs fixing: ${model.errors.join('; ')}`);
    const earlier = await draftOf(drafts, name);
    const looked = earlier ? await looksSoFar(earlier) : 0;
    const given = options.given?.();
    const firstTry = drafts?.get(draftKey(name))?.checked !== true;
    const result = await createDocument(forgiveDocument(model.value, name), folder, name, undefined, earlier);
    if (!result.ok || !result.path || !result.kind) {
      const extra = result.report ? ` Fix these and try again: ${result.report.findings.map((f) => `${f.where}: ${f.detail}`).join('; ')}` : '';
      return fail(`The file was not made. ${(result.errors ?? []).join('; ')}${extra}`);
    }
    const content = await contentMark(result.path);
    const claiming = claimsInBackground(model.value, given, options);
    // A recipe's sections flow on shared pages as the engine decides, so the model's section count is not a page count.
    const isRecipe = typeof model.value === 'object' && model.value !== null && 'recipe' in model.value;
    const expected = isRecipe ? 0 : result.report?.numbers.pages ?? 1;
    const seen = await lookAt(result.path, String((model.value as { kind?: unknown }).kind), expected, folder, look, result.path, looked);
    const figures = figureGate(model.value, given, firstTry, undefined, await claiming);
    if (drafts) drafts.set(draftKey(name), { path: result.path, content, checked: drafts.get(draftKey(name))?.checked === true || figures.note !== '' });
    // Only a Word report has a page count to reach, and a deck a slide count; a sheet or a flyer never gets this sentence.
    const docKind = isRecipe ? undefined : (model.value as { kind?: unknown }).kind;
    const words = given?.person ?? '';
    const again = earlier !== undefined;
    const short = docKind === 'report' ? shortfallSentence(seen.drawn, pagesAsked(words), again) : docKind === 'deck' ? slideCountSentence(seen.drawn, pagesAsked(words, 'slide'), again) : '';
    const warn = result.report?.findings.filter((f) => f.check === 'title-claim' || f.check === 'repeated-title' || f.check === 'figures-in-text') ?? [];
    const advice = warn.length ? ` Also check: ${warn.map((f) => `${f.where}: ${f.detail}`).join('; ')}.` : '';
    const formulas = result.kind === 'xlsx' ? formulaSentence(await workOutFormulas(result.path)) : '';
    // The count is the one drawn in the look, so the reply never says more pages than the file has.
    const drawnSentence = seen.drawn > 0 ? `${path.basename(result.path)} with ${seen.drawn} ${seen.drawn === 1 ? 'page' : 'pages'}` : path.basename(result.path);
    const toCheck = model.checks?.length ? ` Check these: ${[...new Set(model.checks)].join('; ')}.` : '';
    const drawnNotes = result.notes?.length ? ` ${result.notes.join(' ')}` : '';
    return { text: `Made ${drawnSentence}${earlier ? ', in place of the draft made a moment ago' : ''}. Checks passed.${formulas}${advice}${toCheck}${drawnNotes} ${seen.text}${short}${figures.note ? ` ${figures.note}` : ''}`, files: [outcomeFile(result.path, result.kind)], pictures: seen.files, ...(options.given ? { unsourced: { file: path.basename(result.path), open: figures.unsourced } } : {}) };
  }

  if (action === 'change') {
    const name = typeof input.name === 'string' ? path.basename(input.name) : '';
    const pageNumber = Number(input.page);
    if (!name || !Number.isInteger(pageNumber)) return fail('Name the file and the page number to change.');
    const found = await firstMade(folder, name);
    const file = path.join(folder, found || name);
    const exists = found !== '';
    // A change finds the file by its name and folder, so a renamed or moved file has no record: say what to do.
    if (!exists) return fail(`No document called ${name} was made in this folder. If it was renamed or moved, a page cannot be changed; make it again with create from the model, then change the page.`);
    const replacement = forgiveReplacement(input.replacement, await docKindOf(file).catch(() => undefined));
    const result = await changePage(file, pageNumber, replacement);
    if (!result.ok || !result.path || !result.kind) return fail(`The page was not changed. ${(result.errors ?? []).join('; ')}`);
    const draft = drafts?.get(draftKey(path.basename(file).replace(/\.[a-z]+$/i, '')));
    // A file made in this run is read whole, so what an earlier try left on another page is still known. In an older file only the
    // new page is this run's doing.
    const madeNow = draft && draft.path === file ? await readFile(sidecarPath(result.path, 'model'), 'utf8').then((t) => JSON.parse(t) as unknown, () => undefined) : undefined;
    const given = options.given?.();
    const firstTry = draft?.checked !== true;
    const claiming = claimsInBackground(madeNow ?? { pages: [replacement] }, given, options);
    const content = await contentMark(file);
    const looks = await looksSoFar(file);
    const pages = (await readFile(sidecarPath(result.path!, 'model'), 'utf8').then((t) => (JSON.parse(t) as { pages?: unknown[] }).pages?.length ?? 1, () => 1));
    const seen = await lookAt(result.path, await docKindOf(file), pages, folder, look, file, looks);
    const claims = await claiming;
    const figures = madeNow
      ? figureGate(madeNow, given, firstTry, undefined, claims)
      : figureGate({ pages: [replacement] }, given, firstTry, pageNumber, claims);
    if (draft && draft.path === file) {
      draft.content = content;
      draft.checked = draft.checked === true || figures.note !== '';
    }
    return { text: `Changed page ${pageNumber} of ${path.basename(result.path)}. ${seen.text}${figures.note ? ` ${figures.note}` : ''}`, files: [outcomeFile(result.path, result.kind)], pictures: seen.files, ...(options.given ? { unsourced: { file: path.basename(result.path), open: figures.unsourced } } : {}) };
  }

  return fail(`Unknown action. Use create, change or check. Themes: ${THEME_NAMES.join(', ')}.`);
}

/** The first candidate name that has a saved model in this folder, or '' when none has. */
async function firstMade(folder: string, name: string): Promise<string> {
  for (const candidate of candidateNames(name)) {
    if (await readFile(sidecarPath(path.join(folder, candidate), 'model')).then(() => true, () => false)) return candidate;
  }
  return '';
}

function outcomeFile(filePath: string, kind: FileKind) {
  return { path: filePath, mime: MIME[kind], name: path.basename(filePath) };
}
