/**
 * Applies a list of edits to a file the person gave. The new file is written beside the original under a new name; the
 * original is never overwritten. Every edit is checked before anything is saved: an edit that cannot be made, or a file
 * that does not reopen afterwards, leaves nothing behind.
 */
import { readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { freshPath, safeName } from '../index';
import { openPackage, type OfficeKind } from '../office/package';
import { readDocumentFile } from '../read';
import { formulaCellsOf, recalculateWorkbook, storeValues, type CellProblem } from '../recalculate';
import { countPagesOfBytes } from '../pages';
import { findSoffice } from '../render';
import { EditError, EditSession } from './session';
import { BudgetError, withTimeBudget } from '../office/budget';
import { parseOps, type Op } from './ops';
import { editWordDocument } from './word';
import { editDeck } from './pptx';
import { editWorkbook } from './xlsx';

export const AUTHOR = 'Codoptic';

export interface EditRequest {
  ops: unknown;
  /** Word only: make text changes as tracked changes by Codoptic. */
  track?: boolean;
}

export type EditOutcome =
  | {
      ok: true;
      path: string;
      name: string;
      kind: OfficeKind;
      changes: string[];
      notes: string[];
      problems: CellProblem[];
      pages?: { before: number; after: number };
      /** False when LibreOffice is not installed; then formulas and page counts were not checked. */
      libreOffice: boolean;
    }
  | { ok: false; reason: string };

const KIND_OF_EXT: Record<string, OfficeKind> = { docx: 'docx', docm: 'docx', pptx: 'pptx', pptm: 'pptx', xlsx: 'xlsx', xlsm: 'xlsx' };

/** The most time one edit may take, parsing and writing included. LibreOffice has its own limit. */
const EDIT_BUDGET_MS = 60_000;

export async function applyDocumentEdits(file: string, request: EditRequest, now = new Date()): Promise<EditOutcome> {
  try {
    return await withTimeBudget(EDIT_BUDGET_MS, () => applyEdits(file, request, now));
  } catch (error) {
    if (error instanceof BudgetError) return { ok: false, reason: 'Nothing was saved: the edit took too long, so it was stopped. The original is unchanged.' };
    throw error;
  }
}

async function applyEdits(file: string, request: EditRequest, now: Date): Promise<EditOutcome> {
  const ops = parseOps(request.ops);
  if (!ops.ok) return { ok: false, reason: ops.reason };
  const info = await readFile(file).catch(() => undefined);
  if (!info) return { ok: false, reason: `${path.basename(file)} was not found.` };
  const ext = path.extname(file).slice(1).toLowerCase();
  const kind = KIND_OF_EXT[ext];
  if (!kind) return { ok: false, reason: `${path.basename(file)} is not a Word, PowerPoint or Excel file, so it cannot be edited here.` };
  const opened = openPackage(info, kind);
  if (!opened.ok) return { ok: false, reason: opened.reason };
  const session = new EditSession(opened.pkg);
  const date = now.toISOString().replace(/\.\d{3}Z$/, 'Z');
  let changes: string[] = [];
  const notes: string[] = [];
  let formulas = false;
  try {
    if (kind === 'docx') {
      if (request.track) notes.push('Text changes are tracked as Codoptic. Moves and row changes are not tracked.');
      const out = editWordDocument(session, ops.ops, { track: request.track === true, author: AUTHOR, date });
      changes = out.done;
      notes.push(...out.notTracked);
    } else if (kind === 'pptx') {
      if (request.track) notes.push('Tracked changes are for Word; the deck was changed without tracking.');
      const out = editDeck(session, ops.ops);
      changes = out.done;
      notes.push(...out.notTracked);
    } else {
      const out = editWorkbook(session, ops.ops as Op[]);
      changes = out.done;
      formulas = out.formulas;
    }
  } catch (error) {
    if (error instanceof EditError) return { ok: false, reason: `Nothing was saved. ${error.message}` };
    throw error;
  }
  let bytes = session.save();

  const libreOffice = (await findSoffice()) !== undefined;
  const problems: CellProblem[] = [];
  if (kind === 'xlsx' && formulas) {
    const formulaCells = formulaCellsOf(openPackage(bytes, 'xlsx'));
    const calc = await recalculateWorkbook(bytes, formulaCells);
    if (calc.ok) {
      bytes = storeValues(bytes, calc.values);
      problems.push(...calc.problems);
    } else notes.push(calc.reason);
  }

  const dir = path.dirname(file);
  const stem = path.basename(file, path.extname(file));
  const out = await freshPath(dir, safeName(`${stem} edited`), ext);
  await writeFile(out, bytes, { flag: 'wx' });
  const check = await readDocumentFile(out);
  if (!check.ok) {
    await unlink(out).catch(() => undefined);
    return { ok: false, reason: `Nothing was saved. The changed file would not open: ${check.reason}` };
  }

  let pages: { before: number; after: number } | undefined;
  if (kind !== 'xlsx' && libreOffice) {
    const before = await countPagesOfBytes(info, ext);
    const after = await countPagesOfBytes(bytes, ext);
    if (before !== undefined && after !== undefined) pages = { before, after };
  }
  return { ok: true, path: out, name: path.basename(out), kind, changes, notes, problems, pages, libreOffice };
}
