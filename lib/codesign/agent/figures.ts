/**
 * Keeps made-up figures off the boards. A layout that must show numbers is not planned for a brief that gives too few, and a
 * writer who brings in a fact the brief does not hold is asked once to say the point in words. A pitch deck was given a problem
 * slide of five invented statistics, "$800 lost per acre" among them (31 Dec 2026). Kinds whose content is figures by nature
 * (a price list, a dashboard, a phone screen) keep their samples, which are marked and named in the reply. Pure.
 */
import type { Layout } from '../layouts/types';
import type { PlanKind } from './plan';
import { factsIn, givenSet, isGiven, norm, slotRoleOf, type Fact } from './invented';

/** The kinds that tell the reader something is true, so a made-up number on them is a false claim. */
const CLAIMS: ReadonlySet<PlanKind> = new Set(['deck', 'report', 'poster', 'social', 'web']);
/** The same, for a board that is already drawn: the layout families those kinds are built from. */
export const CLAIM_FAMILIES: ReadonlySet<string> = new Set(['slide', 'report', 'poster', 'social', 'web']);
/** Fewer points than this is not a chart. */
const CHART_POINTS = 3;
/** Facts a writer can leave out by saying the point in words. A name or a source line may be the writer's own title. */
const CHECKED: ReadonlySet<Fact['kind']> = new Set(['figure', 'date', 'time', 'email', 'web', 'address', 'quote']);

export function makesClaims(kind: PlanKind): boolean {
  return CLAIMS.has(kind);
}

/** The figures a layout cannot be drawn without. */
export function figuresNeeded(layout: Layout): number {
  return layout.slots.reduce((most, slot) => {
    if (!slot.required) return most;
    if (slot.kind === 'chart') return Math.max(most, CHART_POINTS);
    if (slot.kind === 'figure' && slot.numeric) return Math.max(most, slot.items?.[0] ?? 1);
    return most;
  }, 0);
}

/** A quotation, or words that ask for one. */
const HAS_QUOTE = /[“"][^“”"]{12,}[”"]|\b(quot(?:e|es|ed|ation)|testimonials?|said|says)\b/i;

/** A layout whose whole point is what somebody said, when the brief holds no quotation: its writer would make up a person and their words. */
export function needsQuote(layout: Layout, given: string): boolean {
  return layout.slots.some((slot) => slot.required && slot.kind === 'text' && slotRoleOf(slot.name) === 'quote') && !HAS_QUOTE.test(given);
}

/** People on a team slide who are not in the brief become "Name", for the person to fill in. A made-up colleague is never drawn. */
export function onlyGivenPeople(content: Record<string, unknown>, given: string): Record<string, unknown> {
  if (!Array.isArray(content.people)) return content;
  const said = norm(given);
  const people = content.people.map((person: unknown) => {
    const name = (person as { value?: unknown } | null)?.value;
    return typeof name === 'string' && name.trim() && !said.includes(norm(name)) ? { ...(person as object), value: 'Name' } : person;
  });
  return { ...content, people };
}

/** True when these words would put a person the brief does not name into a team slide's name slot. */
export function isMadeUpPerson(slot: string | undefined, words: string, given: string): boolean {
  return /^person_\d+_name$/.test(slot ?? '') && !/^name$/i.test(words.trim()) && !norm(given).includes(norm(words));
}

/** How many different figures the person gave. */
export function figuresGiven(given: string): number {
  return new Set(factsIn(given, { plain: true }).filter((fact) => fact.kind === 'figure').map((fact) => fact.key)).size;
}

/** A brief shorter than this has no story to set as a page of text. */
const SHORT_BRIEF = 600;

/**
 * The page of figures for a one-page report planned as text, when the brief is little more than two or three figures. Set as text,
 * "deposits up 6%, arrears at 2.1%" filled a third of the page, and the rest was the same facts said twice (31 Dec 2026).
 */
export function pageForFigures(layoutId: string, kind: PlanKind, boards: number, given: string): string | undefined {
  if (kind !== 'report' || boards !== 1 || layoutId !== 'report-text' || given.length > SHORT_BRIEF) return undefined;
  const figures = figuresGiven(given);
  return figures === 2 || figures === 3 ? 'report-summary' : undefined;
}

/** The facts in a board's words that the brief does not hold, as the reader would see them. A chart with no given value is one. */
export function factsNotGiven(content: Record<string, unknown>, given: string): string[] {
  const set = givenSet(given);
  const out: string[] = [];
  const add = (shown: string) => { if (!out.includes(shown)) out.push(shown); };
  const read = (value: unknown, name: string): void => {
    if (typeof value === 'string') {
      for (const fact of factsIn(value, { name })) if (CHECKED.has(fact.kind) && !isGiven(fact, set)) add(fact.shown);
    } else if (Array.isArray(value)) value.forEach((item) => read(item, name));
    else if (value && typeof value === 'object') {
      const chart = value as { labels?: unknown; values?: unknown };
      if (Array.isArray(chart.labels) && Array.isArray(chart.values)) {
        const held = chart.values.some((v) => typeof v === 'number' && [...set.keys].some((key) => parseFloat(key) === v));
        if (!held) add(`the values of ${name}`);
        return;
      }
      for (const item of Object.values(value)) read(item, name);
    }
  };
  for (const [name, value] of Object.entries(content)) read(value, name);
  return out;
}

/** What the writer is told, once. */
export function sayItInWords(facts: string[]): string {
  return `Not drawn yet. The brief does not give: ${facts.slice(0, 12).join('; ')}. A reader would take each as true. Call fill_board again with each point said in words, without it, and leave out an optional slot that has nothing else to say. Keep every fact the brief does give. Only where a required slot cannot be filled without one, keep it and name the slot in samples.`;
}

/** How many of a chart's values the brief gives. A value counts when the brief has it as a figure, or as a percentage. */
export function givenValuesIn(values: unknown[], given: string): number {
  const set = givenSet(given);
  return values.filter((v) => {
    const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
    if (!Number.isFinite(n)) return false;
    const key = `${Math.round(n * 1e6) / 1e6}`;
    return set.keys.has(key) || set.keys.has(`${key}%`);
  }).length;
}

/**
 * A line or bar without the three values the person gave is never drawn: its chart is taken out of the words, and the board is
 * drawn without it. A rising line with no data behind it looks like a growth chart (31 Dec 2026). Pure.
 */
export function dropUngivenCharts(content: Record<string, unknown>, given: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(content)) {
    const chart = value && typeof value === 'object' && !Array.isArray(value) ? (value as { values?: unknown }) : undefined;
    if (chart && Array.isArray(chart.values) && givenValuesIn(chart.values, given) < CHART_POINTS) continue;
    out[name] = value;
  }
  return out;
}
