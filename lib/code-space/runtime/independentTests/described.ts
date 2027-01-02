import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { ToolSpec } from '@/lib/agent/providers';
import { isTestPath } from '../completionEvidence';
import { namedDocuments, type NamedDocument } from './spec';
import { ask, documentsFor, saidIn, type IndependentResult, type TesterInput } from './tester';

/**
 * What a document the request follows says must be there, and is not. The check of a document only calls names the code offers, so a
 * function nobody wrote was never looked for: a goal to rebuild a backend from SPEC.md was called met after 17 checks with 28 of its
 * 229 functions missing, eight of them exported (2 January 2027). This needs no model: the document names them, and no file has them.
 */
export interface Described {
  name: string;
  document: string;
  line: number;
  /** The line that introduces it, as the document has it. */
  words: string;
  /** The headings above it, outermost first: a request may ask for one part of the document. */
  under: string;
  /** The document says other code calls it: of this function itself, or in the heading of the list it stands in. Another helper may have another name. */
  exported: 'itself' | 'listed' | false;
}

/** A list item, heading or table row that begins with `name(`: the place where a document introduces a function. */
const INTRODUCES = /^\s*(?:[-*+]\s+|\d+[.)]\s+|#{1,6}\s+(?:[\d.]+\s+)?|\|\s*)(?:\*\*)?`(?:(?:export|default|async|function|def|func|const)\s+)*([A-Za-z_$][\w$]*)\(/;
const EXPORTED = /\b(?:exports?|exported|public)\b/i;
const INTERNAL = /\b(?:internal|private|not exported)\b/i;
const WORDS = 240;

export function describedIn(documents: NamedDocument[]): Described[] {
  const found = new Map<string, Described>();
  for (const document of documents) {
    let listOfExports = false;
    let headings: string[] = [];
    let fenced = false;
    document.text.split('\n').forEach((text, index) => {
      if (/^\s*(?:```|~~~)/.test(text)) fenced = !fenced;
      if (fenced) return;
      const name = INTRODUCES.exec(text)?.[1];
      // "`renderSvg(spec)` (exported)" says it of that function, not of the helpers below it. "Exports and functions" says it of the list.
      const plain = text.replace(/`[^`]*`/g, '');
      const depth = /^(#{1,6})\s/.exec(text)?.[1]!.length;
      if (depth) headings = [...headings.slice(0, depth - 1), ...Array<string>(Math.max(0, depth - 1 - headings.length)).fill(''), text.replace(/^#+\s+/, '').trim()];
      if (depth) listOfExports = !text.includes('`') && EXPORTED.test(text) && !INTERNAL.test(text);
      if (!name || found.has(name) || name in globalThis) return;
      const exported = INTERNAL.test(plain) ? false : EXPORTED.test(plain) ? 'itself' : listOfExports ? 'listed' : false;
      found.set(name, { name, document: document.path, line: index + 1, words: text.trim().slice(0, WORDS), under: (depth ? headings.slice(0, -1) : headings).filter(Boolean).join(' > '), exported });
    });
  }
  return [...found.values()];
}

const SOURCE = /\.(?:[cm]?[jt]sx?|vue|svelte|py|go|rb|rs|java|kt|swift|cs|php)$/i;
const SCRIPT = /\.(?:[cm]?[jt]sx?|vue|svelte)$/i;
const MOST_FILES = 4_000;
const MOST_CHARS = 1_000_000;
const escaped = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Whether a script gives a name to other files, in any of the usual ways. */
function offers(text: string, name: string): boolean {
  const word = `(?<![\\w$])${escaped(name)}(?![\\w$])`;
  return new RegExp(`\\bexport\\s+(?:default\\s+)?(?:declare\\s+)?(?:abstract\\s+)?(?:async\\s+)?(?:function\\s*\\*?|const|let|var|class)\\s+${word}`).test(text)
    || new RegExp(`\\bexport\\s+(?:const|let|var)\\s*[{[][^}\\]]*${word}`).test(text)
    || new RegExp(`\\bexport\\s*\\{[^}]*${word}`).test(text)
    || new RegExp(`\\bexports\\s*\\.\\s*${word}`).test(text)
    || new RegExp(`\\bmodule\\s*\\.\\s*exports\\s*=\\s*(?:\\{[\\s\\S]*?${word}|${word})`).test(text)
    || new RegExp(`\\bObject\\.assign\\(\\s*(?:module\\.)?exports[\\s\\S]*?${word}`).test(text);
}

/** The described functions the project's own code does not have, in the order of the documents. */
export async function missingFrom(described: Described[], input: { root: string; projectFiles: string[] }): Promise<Described[]> {
  if (!described.length) return [];
  const files = input.projectFiles.filter((file) => SOURCE.test(file) && !isTestPath(file)).slice(0, MOST_FILES);
  // Without a source file to look in there is nothing to compare with: the check of what was changed says so elsewhere.
  if (!files.length) return [];
  let left = described.map((item) => ({ item, word: new RegExp(`(?<![\\w$])${escaped(item.name)}(?![\\w$])`) }));
  for (const file of files) {
    const text = await fs.readFile(path.join(input.root, file), 'utf8').catch(() => '');
    if (!text || text.length > MOST_CHARS) continue;
    // In a script, what the document calls exported has to be exported. Another language has other ways, so there its name is enough.
    left = left.filter(({ item, word }) => !word.test(text) || (item.exported === 'itself' && SCRIPT.test(file) && !offers(text, item.name)));
    if (!left.length) break;
  }
  return left.map(({ item }) => item);
}

const WANTED_TOOL: ToolSpec = {
  name: 'functions_wanted',
  description: 'Which of the listed functions the request wants to be there when the work is done.',
  inputSchema: {
    type: 'object',
    properties: {
      words: { type: 'string', description: 'The words of the request that say what is to be made or restored, copied exactly, 3 to 25 of them. Empty when nothing is.' },
      covers: { type: 'string', description: 'What those words cover: the whole document, or which part, file or function.' },
      wanted: { type: 'string', enum: ['whole_document', 'one_part', 'nothing'] },
      names: { type: 'array', items: { type: 'string' }, description: 'With one_part: the names from the list that lie in that part, and no others. Otherwise empty.' },
    },
    required: ['words', 'covers', 'wanted', 'names'],
  },
};

const WANTED_SYSTEM = `Someone asked for work on software, and named a document of the project. The document describes functions the project does not have. Say which of them the request wants to be there when the work is done.
- Asked to build, rebuild, restore or implement what the document describes, without naming a part: whole_document.
- Asked for a part of it (a section, a file, a module, one function): one_part, with only the names that lie in it. The other sections of the document are not wanted then, even when every function of that one is.
- Asked for a fix, a change, a question answered, tests, or work on the document itself: nothing, unless the request also says that missing functions are to be made.
Call functions_wanted once.`;

/** Names shown to the agent; the rest are counted. */
const MOST_NAMED = 40;
/** The questions already answered in a run: the same names are not asked about twice. */
const answered = new Map<string, { names: string[]; words: string }>();
const MOST_ANSWERS = 200;

/** Under the part of the document each stands in. */
function inSections(items: Described[]): string {
  const sections = new Map<string, Described[]>();
  for (const item of items) {
    const section = `${item.document}${item.under ? `: ${item.under}` : ''}`;
    sections.set(section, [...(sections.get(section) ?? []), item]);
  }
  return [...sections].map(([section, inIt]) => `In ${section}\n${inIt.map((item) => `- ${item.name}: ${item.words}`).join('\n')}`).join('\n\n');
}

type Wants = Pick<TesterInput, 'root' | 'request' | 'projectFiles' | 'written' | 'before' | 'session' | 'signal' | 'clock' | 'previous'>;

/** The functions the request wants and the project lacks. Empty when the request follows no document, or nothing says it wants them. */
export async function lackingFor(input: Wants): Promise<{ lacking: Described[]; others: Described[]; words: string } | null> {
  const named = await namedDocuments(input);
  if (!named.length) return null;
  const gone = await missingFrom(describedIn(named), input);
  if (!gone.some((item) => item.exported)) return null;
  const followed = new Set((await documentsFor(input)).map((item) => item.path));
  const lacking = gone.filter((item) => item.exported && followed.has(item.document));
  if (!lacking.length) return null;
  const key = `${input.root}\0${input.request}\0${lacking.map((item) => item.name).sort().join(' ')}`;
  let wanted = answered.get(key);
  if (!wanted) {
    const content = `The request:\n${input.request}\n\nThe functions the project does not have, by section, each with the line of the document that introduces it:\n\n${inSections(lacking)}`;
    const once = () => ask(input, WANTED_SYSTEM, content, WANTED_TOOL, (row) => {
      if (row.wanted === 'nothing') return { names: [] as string[], words: '' };
      const quote = typeof row.words === 'string' ? row.words.trim() : '';
      // A demand nobody can point to in the request is not one.
      if (!quote || !saidIn(input.request, quote)) return null;
      if (row.wanted === 'whole_document') return { names: lacking.map((item) => item.name), words: quote };
      return row.wanted === 'one_part' && Array.isArray(row.names) ? { names: row.names.filter((name): name is string => typeof name === 'string'), words: quote } : null;
    });
    // A demand nobody made costs more than one left out: a name counts when two answers, given apart, both have it.
    const [first, second] = await Promise.all([once(), once()]);
    if (!first || !second) return null;
    wanted = { names: first.names.filter((name) => second.names.includes(name)), words: first.words };
    if (answered.size >= MOST_ANSWERS) answered.delete(answered.keys().next().value!);
    answered.set(key, wanted);
  }
  const { names, words } = wanted;
  const mine = lacking.filter((item) => names.includes(item.name));
  return mine.length ? { lacking: mine, others: gone.filter((item) => !item.exported && followed.has(item.document)), words } : null;
}

const list = (items: Described[]) => `${items.slice(0, MOST_NAMED).map((item) => `- ${item.document} line ${item.line}: ${item.words}`).join('\n')}${items.length > MOST_NAMED ? `\n- and ${items.length - MOST_NAMED} more` : ''}`;

/** The result of a round in which something the request wants is not there at all: nothing is called before it is. */
export function lackingResult(found: { lacking: Described[]; others: Described[]; words: string }): IndependentResult {
  const documents = [...new Set(found.lacking.map((item) => item.document))].join(', ');
  const names = found.lacking.map((item) => item.name);
  const why = `${names.length === 1 ? 'This function is' : `These ${names.length} functions are`} not there: ${names.slice(0, MOST_NAMED).join(', ')}.`;
  const point = { id: 'P1', requirement: `What ${documents} says other code calls is there.`, example: '', expected: '', ...(found.words ? { asked: found.words } : {}) };
  return {
    status: 'failed', points: [point], held: [], open: [], probes: {}, outputs: {}, lacking: names,
    faults: [{ point, probe: '', shown: '', why, evidence: `${list(found.lacking)}${found.others.length ? `\n\nNot found either, but ${documents} does not say that other code calls them, so another name or form is fine:\n${found.others.slice(0, MOST_NAMED).map((item) => item.name).join(', ')}` : ''}` }],
  };
}

/** What the agent is told of it. */
export function lackingForAgent(result: IndependentResult): string {
  const fault = result.faults[0]!;
  return `Compared with the document the request says to follow, part of the code is not written yet. ${fault.why}\n\n${fault.evidence}\n\nRead what the document says about each, write it in the file the document names, export it, use it where the document says it is used, and test it. Then finish with attempt_completion. The comparison is made again.`;
}
