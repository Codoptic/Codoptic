/**
 * Works out every formula in a workbook with LibreOffice and reads the results back, so an error such as #REF! is
 * found here rather than when the person opens the file. LibreOffice runs on a copy, in its own temporary profile, with
 * recalculation on load forced on and macros off. Without LibreOffice nothing is calculated and the result says so.
 */
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { findSoffice } from './render';
import { openPackage } from './office/package';
import { sharedStrings, sheetCells, sheetList, type SheetCell } from './read/xlsx';

const run = promisify(execFile);
const TIME_LIMIT_MS = 120_000;
let queue: Promise<unknown> = Promise.resolve();

export const ERROR_VALUES = ['#REF!', '#DIV/0!', '#NAME?', '#VALUE!', '#N/A', '#NUM!', '#NULL!'];

export interface CalcValue {
  value: string;
  /** The cell type as written: 'str', 'e', 'b' or undefined for a number. */
  type?: string;
}

export interface CellProblem {
  sheet: string;
  ref: string;
  formula: string;
  problem: string;
}

export type RecalcOutcome =
  | { ok: true; values: Map<string, Map<string, CalcValue>>; problems: CellProblem[] }
  | { ok: false; reason: string };

/** The registry entries that force a recalculation on load and turn macros off, written into the temporary profile. */
export function profileRegistry(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<item oor:path="/org.openoffice.Office.Calc/Formula/Load"><prop oor:name="OOXMLRecalcMode" oor:op="fuse"><value>0</value></prop></item>
<item oor:path="/org.openoffice.Office.Calc/Formula/Load"><prop oor:name="ODFRecalcMode" oor:op="fuse"><value>0</value></prop></item>
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop></item>
</oor:items>
`;
}

function problemOf(value: CalcValue): string | undefined {
  if (value.type === 'e' || ERROR_VALUES.includes(value.value) || value.value.startsWith('Err:')) {
    if (value.value.startsWith('Err:5')) return `a circular reference or calculation error (${value.value})`;
    return value.value;
  }
  return undefined;
}

/** Recalculates a copy of the workbook and returns each formula cell's value, with every error listed. */
export function recalculateWorkbook(bytes: Buffer, formulaCells: Map<string, Set<string>>): Promise<RecalcOutcome> {
  const next = queue.then(() => convert(bytes, formulaCells), () => convert(bytes, formulaCells));
  queue = next.catch(() => undefined);
  return next;
}

async function convert(bytes: Buffer, formulaCells: Map<string, Set<string>>): Promise<RecalcOutcome> {
  const binary = await findSoffice();
  if (!binary) return { ok: false, reason: 'LibreOffice is not installed, so the formulas were not worked out and their values were not checked' };
  const work = await mkdtemp(path.join(os.tmpdir(), 'recalc-'));
  const profile = path.join(work, 'profile');
  try {
    await mkdir(path.join(profile, 'user'), { recursive: true });
    await writeFile(path.join(profile, 'user', 'registrymodifications.xcu'), profileRegistry());
    const input = path.join(work, 'book.xlsx');
    await writeFile(input, bytes);
    const outDir = path.join(work, 'out');
    await mkdir(outDir);
    const args: string[] = ['--headless', '--norestore', '--nolockcheck', '--nodefault', `-env:UserInstallation=file://${profile}`, '--convert-to', 'xlsx:Calc MS Excel 2007 XML', '--outdir', outDir, input];
    const options = { timeout: TIME_LIMIT_MS, env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: work, NODE_ENV: process.env.NODE_ENV ?? 'production' } };
    await run(binary, args, options);
    const converted = await readFile(path.join(outDir, 'book.xlsx'));
    const opened = openPackage(converted, 'xlsx');
    if (!opened.ok) return { ok: false, reason: `LibreOffice wrote a file that could not be read back (${opened.reason})` };
    const pkg = opened.pkg;
    const strings = sharedStrings(pkg);
    const values = new Map<string, Map<string, CalcValue>>();
    const problems: CellProblem[] = [];
    for (const sheet of sheetList(pkg)) {
      const part = pkg.xml(sheet.path);
      if (!part) continue;
      const wanted = formulaCells.get(sheet.name);
      const map = new Map<string, CalcValue>();
      for (const cell of sheetCells(part, strings)) {
        if (wanted && !wanted.has(cell.ref)) continue;
        const value: CalcValue = { value: cell.value, type: cell.type === 'str' || cell.type === 'e' || cell.type === 'b' ? cell.type : undefined };
        map.set(cell.ref, value);
        const problem = problemOf(value);
        if (problem && wanted) problems.push({ sheet: sheet.name, ref: cell.ref, formula: formulaOf(cell), problem });
      }
      values.set(sheet.name, map);
    }
    return { ok: true, values, problems };
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 200) : 'unknown error';
    return { ok: false, reason: `LibreOffice could not work the formulas out (${message})` };
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => undefined);
  }
}

function formulaOf(cell: SheetCell): string {
  return cell.formula ? `=${cell.formula.replace(/^=/, '')}` : '';
}
