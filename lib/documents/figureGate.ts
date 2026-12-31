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

/**
 * The gate for one create or change. `firstTry` is true when this is the first create or change of the file in this run:
 * then the figures are named and the file is kept. `unsourced` is what the file holds now, on any try.
 */
export function figureGate(document: unknown, given: GivenWords | undefined, firstTry: boolean, firstPage?: number): FigureGate {
  if (!given || asksForSamples(given.person)) return { note: '', unsourced: [] };
  const found = figuresNotGiven(document, given.all, firstPage === undefined ? {} : { firstPage });
  if (found.length === 0) return { note: '', unsourced: [] };
  const list = [...new Set(found.map(describeFinding))];
  const quoted = list.map((item) => `"${item}"`).join(', ');
  if (firstTry) {
    return { note: `These were not in the request or in anything you read: ${quoted}. Send the same document again without them, or, when the person asked you to estimate, mark each one "(estimate)" in the document.`, unsourced: list };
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

/**
 * The one plain line the final answer gets in Tic and in Code. Empty when nothing is left open, or when the answer already names
 * every figure itself: a report's answer listed its estimates, and the same list again under it is noise.
 */
export function unsourcedLine(kept: ReadonlyMap<string, readonly string[]> | undefined, answer = ''): string {
  const items = [...new Set([...(kept?.values() ?? [])].flat())].filter((item) => !answer.includes(item.replace(/ \(.*$/, '')));
  return items.length ? `Check these before you send it, they were not in what you gave me: ${items.join('; ')}.` : '';
}
