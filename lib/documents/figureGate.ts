/**
 * What make_document says about figures the run was never given. The first create or change of a file that has such figures
 * is still made, and the reply names them once, so the model can send it again without them or mark them "(estimate)". Nothing
 * is refused a second time. Whatever the file still holds at the end, whether the model tried again or not, goes to the person in
 * one plain line under the final answer (a real model ignored the first note and said nothing, 31 Dec 2026). Off when the person asked for samples, examples, a template or an estimate. Pure.
 */
import { figuresNotGiven, type FigureFinding, type GivenWords } from './givenFigures';

export interface FigureGate {
  /** What the model is told, after the file. Empty when nothing was found. */
  note: string;
  /** The figures still open on a second try, for the final line. */
  unsourced: string[];
}

/** The person asked for something made up, so their figures are the point, not a claim. */
const ASKS_FOR_SAMPLES = /\b(?:examples?\s+(?:data|figures|numbers|values|content|text)|sample\s+(?:data|figures|numbers|values|content|text)|dummy\s+(?:data|text|figures|numbers)|mock(?:ed)?[\s-]up\s+(?:data|figures|numbers)|mock\s+data|template|placeholders?|ideas?\s+for|some\s+ideas|made[\s-]up|make\s+(?:it|them|the\s+figures|the\s+numbers)?\s*up|invent\s+(?:some|the|figures|numbers|data)|fake\s+(?:data|figures|numbers)|scenario|hypothetical|illustrative|estimat(?:e|es|ed|ing)|ballpark|rough\s+(?:figures|numbers)|guess(?:es)?)\b/i;

/** True when the person's own words ask for samples, a template, ideas, a made-up scenario or an estimate. */
export function asksForSamples(personWords: string): boolean {
  return ASKS_FOR_SAMPLES.test(personWords);
}

/** How a finding reads to the person: "2025", or "$2,100 (Soil and compost)" when it sits in a table row. */
export function describeFinding(finding: FigureFinding): string {
  return /^(?:page \d+|the title|the document)$/.test(finding.where) ? finding.figure : `${finding.figure} (${finding.where})`;
}

/** A claim as the person reads it in the note and the final line: its own words, cut at 80 characters on a word boundary. */
export function cutClaim(words: string): string {
  const text = words.replace(/\s+/g, ' ').trim();
  if (text.length <= 80) return text;
  const cut = text.slice(0, 80);
  const at = cut.lastIndexOf(' ');
  return (at > 0 ? cut.slice(0, at) : cut).replace(/[ ,;:]+$/, '');
}

/**
 * The gate for one create or change. `firstTry` is true when this is the first create or change of the file in this run:
 * then the figures and claims are named and the file is kept. `claims` are the claims the run was not given (claimGate.ts), in the
 * same note as the figures. `unsourced` is what the file holds now, on any try.
 */
export function figureGate(document: unknown, given: GivenWords | undefined, firstTry: boolean, firstPage?: number, claims: readonly string[] = []): FigureGate {
  if (!given || asksForSamples(given.person)) return { note: '', unsourced: [] };
  const found = figuresNotGiven(document, given.all, firstPage === undefined ? {} : { firstPage });
  const list = [...new Set([...found.map(describeFinding), ...claims.map(cutClaim)])];
  if (list.length === 0) return { note: '', unsourced: [] };
  const quoted = list.map((item) => `"${item}"`).join(', ');
  if (firstTry) {
    const blank = claims.length > 0 ? ' For a fact the person must supply, put a clear blank such as "[how long the garden has run]" where it goes.' : '';
    return { note: `These were not in the request or in anything you read: ${quoted}. Send the same document again without them, or, when the person asked you to estimate, mark each one "(estimate)" in the document.${blank}`, unsourced: list };
  }
  return { note: `These are still not in what the person gave you or in anything you read: ${quoted}. Do not make the file again for them. Tell the person they were not in what they gave you and must be checked before they send it.`, unsourced: list };
}

/** What one made or changed file still holds that the run was never given. Empty once it is put right. */
export interface OpenFigures {
  file: string;
  open: string[];
}

/** Keeps the latest answer for each file, so a figure taken out on a second try is not reported, and one left in is. */
export function noteOpenFigures(kept: Map<string, string[]>, latest: OpenFigures | undefined): void {
  if (latest) kept.set(latest.file, latest.open);
}

/** The most items the line names: a long list is not read. */
const LINE_ITEMS = 6;

/**
 * The one plain line the final answer gets in Tic and in Code. Empty when nothing is left open, or when the answer already names
 * every figure itself: a report's answer listed its estimates, and the same list again under it is noise.
 */
export function unsourcedLine(kept: ReadonlyMap<string, readonly string[]> | undefined, answer = ''): string {
  const items = [...new Set([...(kept?.values() ?? [])].flat())].filter((item) => !answer.includes(item.replace(/ \(.*$/, '')));
  if (items.length === 0) return '';
  const more = items.length - LINE_ITEMS;
  return `Check these before you send it, they were not in what you gave me: ${items.slice(0, LINE_ITEMS).join('; ')}${more > 0 ? `; and ${more} more` : ''}.`;
}
