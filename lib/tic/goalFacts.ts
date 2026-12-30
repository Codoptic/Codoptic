/**
 * Facts about a goal's finish line, worked out by code from the files in Tic's folder, not by the model. A goal is met only when
 * every fact holds: a claim that disagrees with the files (a missing file, a wrong count, a wrong date, a wrong total, a last line
 * that is not what was asked) can never be "met". Each fact quotes the line it checked, as Code Space's checks quote printed output.
 */
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { countOf } from './goalCount';
import { groupProblem } from './goalGroups';
import { checkQuotes, checkSamePage, type ReadPage } from './goalQuotes';

export interface FactCheck {
  /** True when every fact the finish line asks for holds. */
  ok: boolean;
  /** Plain words for each fact that does not hold, for the person and the next turn. */
  problems: string[];
  /** The lines of the files the facts were read from, quoted. */
  quotes: string[];
  /** What was checked, in short phrases, for a met goal to say in one sentence. */
  checked: string[];
}

/** How many of the things a goal asks for are in its folder now, and what they are called. */
export interface Progress { done: number; total: number; noun: string }

const FILE = /(?:^|[\s“"'(])((?:[\w.-]+\/)*[\w-]+\.(?:md|txt|csv|json|docx|xlsx|html|pdf))(?=$|[\s”"').,;:!?])/giu;
const FOLDER = /(?:^|[\s“"'(])((?:[\w.-]+\/)+[\w.-]+)(?=$|[\s”"').,;:!?])/gu;
const ISO_DATE = /\b(\d{4}-\d{2}-\d{2})\b/gu;
const COUNT = /\b(\d+)\s+(?:different\s+|numbered\s+|separate\s+|new\s+|more\s+|other\s+)*(?:[\w-]+\s+){0,2}?(?:ideas|items|herbs|invoices|lines|rows|entries|files|names|points|steps|tips|options|ledgers)\b/iu;
const CITES = /\bcit(?:es?|ing|ations?)\b[^.]*\[1\]\s*(?:to|through|-|–)\s*\[(\d{1,3})\]/iu;
const WORDS = /\b(\d[\d,]*)\s*(?:to|-|–|and)\s*(\d[\d,]*)\s+words\b/iu;
const LAST_LINE = /last line (?:says|reads|is)\s+[“"]([^”"]+)[”"]/iu;

function fileNamesIn(condition: string): string[] {
  return [...new Set([...condition.matchAll(FILE)].map((match) => match[1]!))];
}

function inside(folder: string, relative: string): string | null {
  const full = path.resolve(folder, relative);
  return full.startsWith(path.resolve(folder) + path.sep) ? full : null;
}

/** Finds a bare file name (no folder) anywhere under the Tic folder, so "ledger-01.txt" kept in trial/ledgers is found. Bounded. */
async function locateNamed(folder: string, name: string): Promise<string | null> {
  const MAX_VISITS = 5000;
  let visits = 0;
  const walk = async (dir: string, prefix: string, depth: number): Promise<string | null> => {
    if (depth > 8 || visits > MAX_VISITS) return null;
    const items = await readdir(dir, { withFileTypes: true }).catch(() => []);
    items.sort((a, b) => a.name.localeCompare(b.name));
    for (const item of items) {
      visits += 1;
      if (item.isFile() && item.name === name) return path.join(prefix, item.name);
    }
    for (const item of items) {
      if (!item.isDirectory()) continue;
      const found = await walk(path.join(dir, item.name), path.join(prefix, item.name), depth + 1);
      if (found) return found;
    }
    return null;
  };
  return walk(folder, '', 0);
}

async function textOf(folder: string, relative: string): Promise<string | null> {
  const full = inside(folder, relative);
  if (!full) return null;
  const info = await stat(full).catch(() => null);
  if (!info?.isFile()) return null;
  return readFile(full, 'utf8').catch(() => null);
}

/**
 * Every amount a line states, with or without cents. On 31 Dec 2026 a report with twelve wrong months was called done because its
 * ledgers held whole amounts ("Total: 1368") and only amounts with cents were compared.
 */
function amountsIn(line: string): number[] {
  return [...line.matchAll(/(?<![\w.])\$?(\d[\d,]*(?:\.\d+)?)(?![\w])/gu)].map((match) => Number(match[1]!.replace(/,/gu, ''))).filter(Number.isFinite);
}

/** The amount on a line that names it: one with cents when there is one ("Total for 3 items: $45.00"), else the last number. */
function amountOf(line: string): number | null {
  const cents = line.match(/\$?(\d[\d,]*\.\d{2})(?!\d)/u)?.[1];
  return cents ? Number(cents.replace(/,/gu, '')) : amountsIn(line).at(-1) ?? null;
}

/** The amount of a table row, as it is written: one with cents when there is one, else the first number after its name. */
function rowAmount(cells: string): string | null {
  return cells.match(/\d[\d,]*\.\d{2}(?!\d)/u)?.[0] ?? cells.match(/(?<![\w.])\d[\d,]*(?:\.\d+)?(?!\w)/u)?.[0] ?? null;
}

const same = (a: number, b: number) => Math.abs(a - b) <= 0.005;

/** The amount a file states as its total: the first "Total" line with a figure. */
function totalOf(body: string): number | null {
  const line = body.split('\n').find((item) => /\btotal\b/iu.test(item) && !/grand total/iu.test(item) && amountOf(item) !== null);
  return line === undefined ? null : amountOf(line);
}

/** Things that are one file each. Rows, ideas and points are inside a file, so a folder's files say nothing about them. */
const ONE_FILE_EACH = /^(ledgers?|invoices?|files?|notes?|reports?|documents?)$/u;

/** Whether a name is one of a numbered set in a folder: "source-01.md" beside "source-02.md". */
const oneOfASet = (name: string, folder: readonly string[]) => {
  const shape = (word: string) => word.toLowerCase().replace(/\d+/gu, '#');
  return /\d/u.test(name) && folder.some((other) => other.toLowerCase() !== name.toLowerCase() && shape(other) === shape(name));
};

/** The folder a finish line names, or undefined. */
const folderIn = (condition: string) => [...condition.matchAll(FOLDER)].map((match) => match[1]!).find((item) => !/\.[a-z0-9]{1,5}$/iu.test(item));

/** How many files are in the folder a finish line names, against the count it asks for. Null when there is no count or folder. */
export async function progressOf(condition: string, folder: string): Promise<Progress | null> {
  const count = countOf(condition);
  const dir = folderIn(condition);
  if (!count || !dir || !ONE_FILE_EACH.test(count.noun)) return null;
  const full = inside(folder, dir);
  if (!full) return null;
  const entries = await readdir(full, { withFileTypes: true }).catch(() => null);
  if (!entries) return null;
  const there = entries.filter((entry) => entry.isFile() && !entry.name.startsWith('.')).map((entry) => entry.name);
  // A file the finish line names under another word (the summary beside the invoices) is not one of the things counted. The ends
  // of a range are: "15 notes, source-01.md to source-15.md" was counted as 13 on 31 Dec 2026, and finished work was sent back.
  const one = count.noun.replace(/s$/u, '');
  const named = new Set(fileNamesIn(condition).map((file) => path.basename(file).toLowerCase()).filter((name) => !name.includes(one) && !oneOfASet(name, there)));
  const done = there.filter((name) => !named.has(name.toLowerCase())).length;
  return { done, total: count.total, noun: count.noun };
}

/** A file longer than this is not one of a set of short, like files. */
const SHAPE_LINES = 12;
const SHAPE_FILES = 1000;

/**
 * What the files of a folder have in common, as lines of evidence: how many share each layout, what stands after each label in file
 * order, and in how many the last amount is the sum of the ones before it. It only tells what is there and asks for nothing. The
 * check used to see one ledger of 120 and could never settle "each ledger has".
 */
export async function sharedShape(folder: string, dir: string, only?: (name: string) => boolean): Promise<string[]> {
  const full = inside(folder, dir);
  if (!full) return [];
  const names = (await readdir(full).catch(() => [] as string[])).filter((name) => !name.startsWith('.') && (only?.(name) ?? true)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).slice(0, SHAPE_FILES);
  const files: Array<{ name: string; lines: string[] }> = [];
  for (const name of names) {
    const lines = (await textOf(folder, path.join(dir, name)))?.split('\n').map((line) => line.trim()).filter(Boolean);
    if (lines) files.push({ name, lines });
  }
  if (files.length < 3) return [];
  const label = /^([\p{L}][\p{L} ]{0,30}):\s*(\S.*)$/u;
  const shapeOf = (lines: string[]) => lines.map((line) => {
    const labelled = label.exec(line);
    if (labelled) return `“${labelled[1]}: ${/^\$?[\d,.]+$/u.test(labelled[2]!) ? '<amount>' : '<words>'}”`;
    return `“${line.replace(/\d[\d,.]*/gu, '#').slice(0, 60)}”`;
  }).join(', ');
  const groups = new Map<string, string[]>();
  for (const file of files) {
    const shape = file.lines.length > SHAPE_LINES ? '' : shapeOf(file.lines);
    groups.set(shape, [...(groups.get(shape) ?? []), file.name]);
  }
  const ordered = [...groups].filter(([shape]) => shape).sort((a, b) => b[1].length - a[1].length);
  // Files that are each written their own way have no layout to tell of.
  if (!ordered.length || ordered[0]![1].length < files.length / 2) return [];
  const told = ordered.slice(0, 3).map(([shape, of]) => `${of.length} of ${files.length} files in ${dir} have exactly these lines, in this order: ${shape}${of.length <= 3 ? ` (${of.join(', ')})` : ''}`);
  const alike = files.filter((file) => file.lines.length <= SHAPE_LINES && shapeOf(file.lines) === ordered[0]![0]);
  alike[0]!.lines.forEach((line, at) => {
    const named = label.exec(line);
    if (!named || /^\$?[\d,.]+$/u.test(named[2]!)) return;
    const runs: Array<{ word: string; n: number }> = [];
    for (const file of alike) {
      const word = label.exec(file.lines[at]!)![2]!.slice(0, 40);
      if (runs.at(-1)?.word === word) runs.at(-1)!.n += 1;
      else runs.push({ word, n: 1 });
    }
    if (runs.length <= 40 && runs.length < alike.length) told.push(`“${named[1]}:” in file order: ${runs.map((run) => `${run.word} in ${run.n}`).join(', then ')}`);
  });
  const sums = alike.map((file) => file.lines.map((line) => label.exec(line)?.[2]).filter((word): word is string => Boolean(word && /^\$?[\d,.]+$/u.test(word))).map((word) => Number(word.replace(/[$,]/gu, ''))));
  if (sums.every((amounts) => amounts.length >= 3)) {
    const right = sums.filter((amounts) => same(amounts.at(-1)!, amounts.slice(0, -1).reduce((a, b) => a + b, 0))).length;
    // Told only when it is plainly the layout of these files: elsewhere the last number is not meant to be a sum.
    if (right >= sums.length / 2) told.push(`In ${right} of ${sums.length} of them the last amount is the sum of the amounts before it`);
  }
  return told;
}

/** Tells of each change in the count while a turn works. Returns the stop. A count that cannot be read is skipped. */
export function followCount(read: () => Promise<Progress | null>, tell: (now: Progress) => void | Promise<void>, from?: number, everyMs = 5_000): () => void {
  let last = from;
  let reading = false;
  let stopped = false;
  const timer = setInterval(() => {
    if (reading) return;
    reading = true;
    void read()
      .then(async (now) => {
        if (stopped || !now || now.done === last) return;
        last = now.done;
        await tell(now);
      })
      .catch(() => undefined)
      .finally(() => { reading = false; });
  }, everyMs);
  timer.unref?.();
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}

/** `pages` gives what the tools returned in this conversation, for a finish line that asks for exact quotes. */
export async function checkFacts(condition: string, folder: string, pages?: () => Promise<ReadPage[]>): Promise<FactCheck> {
  const problems: string[] = [];
  const quotes: string[] = [];
  const checked: string[] = [];
  const files = fileNamesIn(condition);
  const bodies = new Map<string, string>();

  for (const file of files) {
    // A bare name ("invoice-12.txt") that another named path ends with ("trial/invoices/invoice-12.txt") is the same file.
    if (!file.includes('/') && files.some((other) => other !== file && other.endsWith(`/${file}`))) continue;
    // A bare name is looked for at the top of the Tic folder first, then under it.
    const where = file.includes('/') ? file : (await locateNamed(folder, file)) ?? file;
    const body = await textOf(folder, where);
    if (body === null) {
      problems.push(`${file} is not in your Tic folder.`);
      continue;
    }
    bodies.set(file, body);
    quotes.push(`${file} is at ${where}`);
    checked.push(file);
  }

  // A named file that is one of the things counted (ledger-001.txt of 120 ledgers) is an example, not the report: what the goal
  // says about a report's rows, last line or dates is never asked of it. On 31 Dec 2026 a finished goal was refused eight times
  // because ledger-001.txt "had no row for January", and correct work was rewritten to satisfy it.
  const thing = countOf(condition)?.noun.replace(/s$/u, '');
  const countedDir = thing && ONE_FILE_EACH.test(thing) ? folderIn(condition) : undefined;
  const inCounted = countedDir ? await readdir(inside(folder, countedDir) ?? folder).catch(() => [] as string[]) : [];
  const isReport = (file: string) => !thing || !ONE_FILE_EACH.test(thing) || !(path.basename(file).toLowerCase().includes(thing) || oneOfASet(path.basename(file), inCounted));
  const reports = new Map([...bodies].filter(([file]) => isReport(file)));
  /** A rule the goal states once is met when one of its files meets it: with several files, code cannot tell which one was meant. */
  const oneOf = (found: Array<string | null>) => { if (found.length && !found.includes(null)) problems.push(found[0]!); };

  // A count: "40 different numbered ideas" in a named file must have 40 numbered lines.
  const count = COUNT.exec(condition);
  // A count with a folder: the folder must hold that many files, so a count that is short is never met.
  const counted = countOf(condition);
  const progress = counted ? await progressOf(condition, folder) : null;
  if (progress) {
    quotes.push(`${progress.done} ${progress.noun} are in the folder`);
    if (progress.done < progress.total) problems.push(`${progress.done} ${progress.noun} are in the folder, but the goal asks for ${progress.total}.`);
    else checked.push(`${progress.total} ${progress.noun}`);
    const dir = folderIn(condition);
    if (dir) quotes.push(...await sharedShape(folder, dir));
    // Asked once all of them are there: before that, the count is what is short.
    const uneven = dir && progress.done >= progress.total ? await groupProblem(condition, folder, dir) : null;
    if (uneven) problems.push(uneven);
    const full = dir ? inside(folder, dir) : null;
    const quoted = full && pages && progress.done >= progress.total ? await checkQuotes(condition, full, await pages()) : null;
    if (quoted?.told) quotes.push(quoted.told);
    if (quoted?.problem) problems.push(quoted.problem);
    const samePage = full && progress.done >= progress.total ? await checkSamePage(condition, full) : null;
    if (samePage?.told) quotes.push(samePage.told);
    if (samePage?.problem) problems.push(samePage.problem);
  }
  if (count && reports.size) {
    const wanted = Number(count[1]);
    const found: Array<string | null> = [];
    for (const [file, body] of reports) {
      const numbered = body.split('\n').filter((line) => /^\s*\d+[.)]\s+\S/u.test(line));
      if (!numbered.length) continue;
      quotes.push(`${file}: ${numbered.length} numbered lines`);
      found.push(numbered.length === wanted ? null : `${file} has ${numbered.length} numbered lines, but the goal asks for ${wanted}.`);
    }
    oneOf(found);
  }

  // A last line: "its last line says “Total: 40”" must be the last line of the named file.
  const last = LAST_LINE.exec(condition);
  if (last && reports.size) {
    const found: Array<string | null> = [];
    for (const [file, body] of reports) {
      const lines = body.split('\n').map((line) => line.trim()).filter(Boolean);
      const lastLine = lines.at(-1) ?? '';
      quotes.push(`${file}, last line: ${lastLine}`);
      found.push(lastLine.toLowerCase().includes(last[1]!.toLowerCase()) ? null : `The last line of ${file} is “${lastLine}”, not “${last[1]}”.`);
    }
    oneOf(found);
  }

  // A length: "300 to 700 words". Told to the final check either way, which cannot count words.
  const length = WORDS.exec(condition);
  if (length && reports.size) {
    const [least, most] = [Number(length[1]!.replace(/,/gu, '')), Number(length[2]!.replace(/,/gu, ''))];
    oneOf([...reports].map(([file, body]) => {
      const words = (body.match(/[\p{L}\p{N}][\p{L}\p{N}'’.-]*/gu) ?? []).length;
      quotes.push(`${file} is ${words} words long`);
      return words >= least && words <= most ? null : `${file} is ${words} words long, but the goal asks for ${least} to ${most}.`;
    }));
  }

  // Citations: "cites every note by its number, like [1] to [15]". "[2, 6]" and "[3-5]" count as each of their numbers.
  const cites = CITES.exec(condition);
  if (cites && reports.size) {
    oneOf([...reports].map(([file, body]) => {
      const cited = new Set([...body.matchAll(/\[(\d{1,3}(?:\s*[,–-]\s*\d{1,3})*)\]/gu)].flatMap((match) => match[1]!.split(',').flatMap((part) => {
        const [from, to] = part.split(/[–-]/u).map(Number) as [number, number?];
        return to === undefined ? [from] : Array.from({ length: Math.max(0, Math.min(to, 999) - from + 1) }, (_, i) => from + i);
      })));
      const missing = Array.from({ length: Number(cites[1]) }, (_, i) => i + 1).filter((n) => !cited.has(n));
      quotes.push(missing.length ? `${file} does not cite ${missing.map((n) => `[${n}]`).join(', ')}` : `${file} cites each of [1] to [${cites[1]}]`);
      return missing.length ? `${file} does not cite ${missing.map((n) => `[${n}]`).join(', ')}.` : null;
    }));
  }

  // Dates: each ISO date the goal names must appear in the files it names.
  const dates = [...condition.matchAll(ISO_DATE)].map((match) => match[1]!);
  if (dates.length && bodies.size) {
    const all = [...bodies.values()].join('\n');
    for (const date of new Set(dates)) {
      if (!all.includes(date)) problems.push(`${date} is not in ${files.join(' or ')}.`);
      else quotes.push(`${date} appears in ${files.join(' or ')}`);
    }
  }

  // A grand total: when the goal asks for the sum of the totals in a folder, the grand total must equal that sum.
  if (/\b(grand total|sum of)\b/iu.test(condition)) {
    const folders = [...condition.matchAll(FOLDER)].map((match) => match[1]!).filter((item) => !/\.[a-z0-9]{1,5}$/iu.test(item));
    for (const dir of new Set(folders)) {
      const full = inside(folder, dir);
      if (!full) continue;
      const names = await readdir(full).catch(() => [] as string[]);
      const amounts: number[] = [];
      for (const name of names.sort()) {
        const body = await textOf(folder, path.join(dir, name));
        const total = body === null ? null : totalOf(body);
        if (total !== null) {
          amounts.push(total);
          quotes.push(`${path.join(dir, name)}: total ${total.toFixed(2)}`);
        }
      }
      if (!amounts.length) continue;
      const sum = Math.round(amounts.reduce((a, b) => a + b, 0) * 100) / 100;
      for (const [file, body] of bodies) {
        const line = body.split('\n').find((item) => /grand total/iu.test(item));
        if (!line) continue;
        const stated = rowAmount(line);
        quotes.push(`${file}: ${line.trim()}`);
        // Another column (how many ledgers) may stand beside the amount, so the row is right when any of its numbers is the sum.
        if (!amountsIn(line).some((amount) => same(amount, sum))) {
          problems.push(`The grand total in ${file} is ${stated ?? 'missing'}, but the totals in ${dir} add up to ${sum.toFixed(2)}.`);
        }
      }
    }
  }

  // A monthly table: each month row in a named report must equal the total of the ledgers for that month (their Month lines).
  if (/\bmonth/iu.test(condition)) {
    const reportName = files.find((file) => reports.has(file) && /\.(md|txt|csv|html)$/iu.test(file));
    const reportBody = reportName ? bodies.get(reportName) : undefined;
    const folders = [...condition.matchAll(FOLDER)].map((match) => match[1]!).filter((item) => !/\.[a-z0-9]{1,5}$/iu.test(item));
    if (reportName && reportBody !== undefined) {
      for (const dir of new Set(folders)) {
        const full = inside(folder, dir);
        if (!full) continue;
        const names = await readdir(full).catch(() => [] as string[]);
        const byMonth = new Map<string, number>();
        for (const name of names.sort()) {
          const body = await textOf(folder, path.join(dir, name));
          const month = body?.match(/^\s*Month:\s*([A-Za-z]+)/mu)?.[1];
          const total = body === null ? null : totalOf(body);
          if (!month || total === null) continue;
          byMonth.set(month.toLowerCase(), Math.round(((byMonth.get(month.toLowerCase()) ?? 0) + total) * 100) / 100);
        }
        if (!byMonth.size) continue;
        const rows = new Map<string, { text: string; value: string; all: number[] }>();
        for (const line of reportBody.split('\n')) {
          const row = line.match(/^\|\s*\**([A-Za-z]+)\b[^|]*\|(.*)$/u);
          const value = row ? rowAmount(row[2]!) : null;
          if (row && value !== null && byMonth.has(row[1]!.toLowerCase())) rows.set(row[1]!.toLowerCase(), { text: line.trim(), value, all: amountsIn(row[2]!) });
        }
        for (const [month, sum] of byMonth) {
          const row = rows.get(month);
          const shown = month.charAt(0).toUpperCase() + month.slice(1);
          if (!row) { problems.push(`${reportName} has no row for ${shown}, but ${dir} has ledgers for it.`); continue; }
          quotes.push(`${reportName}: ${row.text}`);
          if (!row.all.some((amount) => same(amount, sum))) problems.push(`${reportName} gives ${row.value} for ${shown}, but the ${dir} ledgers for ${shown} add up to ${sum.toFixed(2)}.`);
        }
      }
    }
  }

  return { ok: problems.length === 0, problems, quotes, checked: problems.length === 0 ? checked : [] };
}
