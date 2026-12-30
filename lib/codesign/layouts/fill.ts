/**
 * Fill a layout with words, numbers, pictures and tables. Pure: returns the design's own elements, or one line per problem
 * that says what to change. Empty optional slots are left out and the composition closes up. Text over its limit steps down
 * the type scale at most two steps; beyond that it is refused with the number of characters to cut.
 */
import { z } from 'zod';
import { ID_RE } from '../allow';
import { makeCtx, themeTokens } from './build';
import { findLayout, layoutIds } from './catalogue';
import { forgiveShape } from './forgive';
import { capacityAt, MAX_STEPS, SIZES, STEP_FACTOR } from './scale';
import { THEMES, themeById } from './themes';
import type { DesignElement, DesignNode } from '../types';
import type { FillOk, FillResult, Layout, SizeKey, SlotSpec, TextSlot } from './types';

export interface FillInput {
  theme: string;
  size?: SizeKey;
  content: Record<string, unknown>;
}

/** The step a text of this length needs in a slot whose limit is `max` at the largest size. -1 when it is too long at every step. */
export function stepFor(length: number, max: number): number {
  for (let step = 0; step <= MAX_STEPS; step += 1) if (length <= capacityAt(max, step)) return step;
  return -1;
}

function isAbsent(v: unknown): boolean {
  if (v === undefined || v === null) return true;
  if (typeof v === 'string') return v.trim() === '';
  if (Array.isArray(v)) return v.length === 0;
  return false;
}

/** A figure or price starts with its number, after an optional lead-in, sign, currency or country code: "$45 per 100", "from $9", "A$120", "10,000+". "per 100" does not. */
const FIGURE_RE = /^(?:(?:[Ff]rom|[Uu]p to|[Aa]bout|[Oo]ver|[Uu]nder|[Oo]nly)\s+)?(?:[A-Z]{1,3}(?=\s?[$€£¥\d]))?\s?[^A-Za-z\d\s]{0,2}\s?\d/;
/** What a price may say in words. */
const PRICE_WORDS_RE = /^(free|included|no charge|sold out|poa|price on (request|application)|ask us)$/i;
const isFigure = (s: string) => FIGURE_RE.test(s.trim()) || PRICE_WORDS_RE.test(s.trim());

/** Zod schema for one slot. Messages name the slot and say what to change. */
function slotSchema(slot: SlotSpec): z.ZodType {
  switch (slot.kind) {
    case 'text': {
      if (slot.choices) {
        const picks = slot.choices as [string, ...string[]];
        return z.enum(picks, { error: `${slot.name} must be one of: ${picks.join(', ')}.` });
      }
      const cap = capacityAt(slot.max, MAX_STEPS);
      return z.string({ error: `${slot.name} must be a line of text.` }).trim()
        .min(1, { error: `${slot.name} is empty. Give it a line of text, or leave it out if it is optional.` })
        .superRefine((s, ctx) => {
          if (s.length > cap) ctx.addIssue({ code: 'custom', message: `${slot.name} is ${s.length} characters. Cut ${s.length - cap} characters (the most is ${cap}).` });
        });
    }
    case 'list': {
      const cap = capacityAt(slot.max, MAX_STEPS);
      return z.array(z.string({ error: `${slot.name} items must be text.` }).trim().min(1, { error: `${slot.name} has an empty item. Remove it.` }), { error: `${slot.name} must be a list of text items.` })
        .min(slot.items[0], { error: `${slot.name} needs at least ${slot.items[0]} items.` })
        .max(slot.items[1], { error: `${slot.name} takes at most ${slot.items[1]} items. Merge or drop some.` })
        .superRefine((items, ctx) => {
          items.forEach((s, i) => {
            if (s.length > cap) ctx.addIssue({ code: 'custom', message: `${slot.name} item ${i + 1} is ${s.length} characters. Cut ${s.length - cap} characters (the most is ${cap}).` });
          });
        });
    }
    case 'figure': {
      const figure = z.object({
        value: z.string({ error: `${slot.name} needs a value, such as "14" or "$2.4m".` }).trim().min(1, { error: `${slot.name} has an empty value.` }).superRefine((s, ctx) => {
          const cap = capacityAt(slot.max, MAX_STEPS);
          if (s.length > cap) ctx.addIssue({ code: 'custom', message: `${slot.name} value is ${s.length} characters. Cut ${s.length - cap} characters (the most is ${cap}).` });
          if (slot.numeric && !isFigure(s)) ctx.addIssue({ code: 'custom', message: `${slot.name} value "${s}" is not a figure. Give a figure such as 12 or $12.50 in value, and the words in label.` });
        }),
        label: z.string({ error: `${slot.name} needs a label.` }).trim().min(1, { error: `${slot.name} needs a label.` }).max(slot.labelMax, { error: `${slot.name} label is over ${slot.labelMax} characters. Cut the label.` }),
      });
      if (!slot.items) return figure;
      return z.array(figure, { error: `${slot.name} must be a list of value and label pairs.` })
        .min(slot.items[0], { error: `${slot.name} needs at least ${slot.items[0]} figures.` })
        .max(slot.items[1], { error: `${slot.name} takes at most ${slot.items[1]} figures.` });
    }
    case 'picture':
      return z.object({
        asset: z.string({ error: `${slot.name} must name a picture the design already holds.` }).regex(ID_RE, { error: `${slot.name} asset id may only hold letters, digits, - and _.` }),
        alt: z.string({ error: `${slot.name} needs alt text: a short description of the picture.` }).max(200, { error: `${slot.name} alt text is over 200 characters.` }),
      });
    case 'chart':
      return z.object({
        kind: z.enum(['bars', 'line', 'donut'], { error: `${slot.name} kind must be "bars", "line" or "donut".` }),
        labels: z.array(z.string().trim().min(1).max(18, { error: `${slot.name} labels must be 18 characters or fewer.` }).superRefine((l, ctx) => {
          // A label is a word or a year. A number, percentage or amount belongs in values, never in the label.
          if (!/[a-zA-Z]/.test(l) && !/^\d{4}$/.test(l)) ctx.addIssue({ code: 'custom', message: `${slot.name} label "${l}" is a value, not a label. Put numbers in values and words in labels.` });
        }), { error: `${slot.name} labels must be a list.` }),
        values: z.array(z.number({ error: `${slot.name} values must be numbers.` }).finite().min(0, { error: `${slot.name} values cannot be negative.` })),
        unit: z.string().max(4).optional(),
        title: z.string().trim().min(1).max(40, { error: `${slot.name} title must be 40 characters or fewer.` }).optional(),
        series: z.array(z.object({ name: z.string().trim().min(1).max(18), values: z.array(z.number().finite().min(0)) })).optional(),
      }).superRefine((c, ctx) => {
        // Two unlike figures are not a chart. A bar or line chart needs three values of one measure; a donut needs a whole to show parts of.
        if ((c.kind === 'bars' || c.kind === 'line') && c.values.length < 3) {
          ctx.addIssue({ code: 'custom', message: `${slot.name} needs three or more values of the same measure. Show two figures as figures instead.` });
        }
        if (c.kind === 'donut' && (c.values.length < 2 || c.values.reduce((sum, v) => sum + v, 0) <= 0)) {
          ctx.addIssue({ code: 'custom', message: `${slot.name} is a donut, so it needs parts of a whole: at least two values that add up to more than zero.` });
        }
        for (const [si, sr] of (c.series ?? []).entries()) if (sr.values.length !== c.labels.length) ctx.addIssue({ code: 'custom', message: `${slot.name} series ${si + 1} has ${sr.values.length} values for ${c.labels.length} labels.` });
        if (c.labels.length !== c.values.length) ctx.addIssue({ code: 'custom', message: `${slot.name} has ${c.labels.length} labels and ${c.values.length} values. Make them the same length.` });
        if (c.values.length < slot.points[0] || c.values.length > slot.points[1]) {
          ctx.addIssue({ code: 'custom', message: `${slot.name} needs ${slot.points[0]} to ${slot.points[1]} points, got ${c.values.length}.` });
        }
        if (c.values.length > 0 && c.values.every((v) => v === 0)) ctx.addIssue({ code: 'custom', message: `${slot.name} values are all zero, so there is nothing to draw.` });
      });
    case 'table':
      return z.object({
        columns: z.array(z.string().trim().min(1), { error: `${slot.name} columns must be a list of names.` })
          .min(slot.columns[0], { error: `${slot.name} needs ${slot.columns[0]} to ${slot.columns[1]} columns.` })
          .max(slot.columns[1], { error: `${slot.name} needs ${slot.columns[0]} to ${slot.columns[1]} columns.` }),
        rows: z.array(z.array(z.string()), { error: `${slot.name} rows must be lists of cells.` })
          .min(slot.rows[0], { error: `${slot.name} needs ${slot.rows[0]} to ${slot.rows[1]} rows.` })
          .max(slot.rows[1], { error: `${slot.name} needs ${slot.rows[0]} to ${slot.rows[1]} rows.` }),
      }).superRefine((t, ctx) => {
        const cap = capacityAt(slot.max, MAX_STEPS);
        t.rows.forEach((r, ri) => {
          const price = slot.priceColumn === undefined ? undefined : r[slot.priceColumn];
          if (price !== undefined && !isFigure(price)) ctx.addIssue({ code: 'custom', message: `${slot.name} row ${ri + 1} has "${price}" where the price goes. Give a price such as $12.50 or $45 per 100.` });
          if (r.length !== t.columns.length) ctx.addIssue({ code: 'custom', message: `${slot.name} row ${ri + 1} has ${r.length} cells; the table has ${t.columns.length} columns. Make them match.` });
          r.forEach((cell, ci) => {
            if (cell.length > cap) ctx.addIssue({ code: 'custom', message: `${slot.name} row ${ri + 1} cell ${ci + 1} is ${cell.length} characters. Cut ${cell.length - cap} characters (the most is ${cap}).` });
          });
        });
      });
  }
}

/** The steps a validated slot needs, for the slots that have type to step down. */
function stepsOf(slot: SlotSpec, value: unknown): number | undefined {
  if (slot.kind === 'text') return stepFor(String(value).length, slot.max);
  if (slot.kind === 'list') return Math.max(0, ...(value as string[]).map((s) => stepFor(s.length, slot.max)));
  if (slot.kind === 'figure') {
    const figures = (Array.isArray(value) ? value : [value]) as Array<{ value: string }>;
    return Math.max(0, ...figures.map((f) => stepFor(f.value.length, slot.max)));
  }
  if (slot.kind === 'table') {
    const cells = (value as { rows: string[][] }).rows.flat();
    return Math.max(0, ...cells.map((c) => stepFor(c.length, slot.max)));
  }
  return undefined;
}

function describeSlots(layout: Layout): string {
  return layout.slots.map((s) => `${s.name} (${s.required ? 'required' : 'optional'})`).join(', ');
}

/** Slots that a measurer found too big at their step: `extra` gives the step each one must use at least. */
/**
 * Repeated spaces and tabs become one space in every string of a slot. A line break is kept, so each line of a text slot stays on
 * its own line (the text is then drawn with its breaks kept), and empty lines are dropped.
 */
export function squeezeSpaces<T>(value: T): T {
  if (typeof value === 'string') {
    return value.split(/\r?\n/).map((line) => line.replace(/[ \t\f\v\u00a0]+/g, ' ').trim()).filter(Boolean).join('\n') as T;
  }
  if (Array.isArray(value)) return value.map((v) => squeezeSpaces(v)) as T;
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, squeezeSpaces(v)])) as T;
  return value;
}

export function fillLayout(layoutId: string, input: FillInput, extra: Record<string, number> = {}): FillResult {
  const layout = findLayout(layoutId);
  if (!layout) return { ok: false, layout: layoutId, errors: [`There is no layout "${layoutId}". Use one of: ${layoutIds().join(', ')}.`] };

  const errors: string[] = [];
  const theme = themeById(input.theme);
  if (!theme) errors.push(`There is no theme "${input.theme}". Use one of: ${THEMES.map((t) => t.id).join(', ')}.`);

  const size = input.size ?? layout.defaultSize;
  if (!layout.sizes.includes(size)) {
    errors.push(`${layout.id} comes in ${layout.sizes.join(', ')}, not "${size}". Use ${layout.sizes.map((s) => `"${s}"`).join(' or ')}.`);
  }

  const known = new Set(layout.slots.map((s) => s.name));
  const content: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input.content ?? {})) {
    if (!known.has(key)) {
      errors.push(`"${key}" is not a slot of ${layout.id}. The slots are: ${describeSlots(layout)}.`);
      continue;
    }
    if (!isAbsent(value)) content[key] = squeezeSpaces(value);
  }

  const omitted: string[] = [];
  for (const slot of layout.slots) {
    if (content[slot.name] === undefined) {
      if (slot.required) errors.push(`${slot.name} is required. ${slot.hint}`);
      else omitted.push(slot.name);
    }
  }

  // Validate what was given, slot by slot, so every problem is reported together.
  const parsedContent: Record<string, unknown> = {};
  for (const slot of layout.slots) {
    const value = content[slot.name];
    if (value === undefined) continue;
    const result = slotSchema(slot).safeParse(forgiveShape(slot, value));
    if (!result.success) {
      // A message with no slot name in it helps nobody: the shape was wrong, so the hint says which shape is wanted.
      for (const issue of result.error.issues) errors.push(/^Invalid input/.test(issue.message) ? `${slot.name} has the wrong shape. ${slot.hint}` : issue.message);
      continue;
    }
    parsedContent[slot.name] = result.data;
  }

  if (errors.length > 0 || !theme) return { ok: false, layout: layout.id, errors };

  const steps: Record<string, number> = {};
  for (const slot of layout.slots) {
    if (parsedContent[slot.name] === undefined) continue;
    const s = stepsOf(slot, parsedContent[slot.name]);
    if (s !== undefined) steps[slot.name] = Math.min(MAX_STEPS, Math.max(0, s, extra[slot.name] ?? 0));
  }

  const spec = SIZES[size];
  const ctx = makeCtx({ theme, size: spec, content: parsedContent, steps, layout });
  const root = layout.build(ctx);
  return {
    ok: true,
    layout: layout.id,
    theme: theme.id,
    size,
    kind: spec.kind,
    w: spec.w,
    h: spec.h,
    fluid: Boolean(spec.fluid),
    root,
    tokens: themeTokens(theme),
    steps,
    omitted,
  } satisfies FillOk;
}

/** The longest text a slot holds at the smallest step, for the gallery and the tests. */
export function longestFor(slot: TextSlot): number {
  return capacityAt(slot.max, MAX_STEPS);
}

export { STEP_FACTOR };

/**
 * The element ids that overflow their boxes once the board is drawn. The caller draws it (in a browser, with the real
 * fonts or a stated fallback) and returns the ids of the elements whose text does not fit. Pure layouts never call it.
 */
export interface Overflow {
  /** The element id that overflows. */
  id: string;
  /** The height the words need, in px, and the height of the box. */
  need: number;
  room: number;
}
export type Measure = (filled: FillOk) => Promise<Overflow[]>;

/** The words an element shows, joined. Empty when the element is not found. */
function wordsOf(node: DesignNode, id: string): string | undefined {
  const find = (n: DesignNode): DesignElement | undefined => {
    if (!('id' in n)) return undefined;
    if (n.id === id) return n;
    for (const child of n.children) {
      const hit = find(child);
      if (hit) return hit;
    }
    return undefined;
  };
  const hit = find(node);
  if (!hit) return undefined;
  const parts: string[] = [];
  const collect = (n: DesignNode) => {
    if ('text' in n) parts.push(n.text);
    else for (const child of n.children) collect(child);
  };
  collect(hit);
  return parts.join(' ').replace(/\u00a0/g, ' ');
}

/** The slot whose given words are these words, or the longest given words the element contains. Builders may give an element any id, so the words decide. */
function slotOf(layout: Layout, input: FillInput, text: string | undefined): { slot: SlotSpec; value: string } | undefined {
  if (!text) return undefined;
  const shown = text.trim();
  let best: { slot: SlotSpec; value: string } | undefined;
  const consider = (slot: SlotSpec, value: string) => {
    const v = value.trim();
    if (!v) return;
    if (v === shown) best = { slot, value: v };
    else if (shown.includes(v) && (!best || (best.value !== shown && v.length > best.value.length))) best = { slot, value: v };
  };
  for (const slot of layout.slots) {
    const given = input.content?.[slot.name];
    if (typeof given === "string") consider(slot, given);
    else if (Array.isArray(given)) for (const item of given) if (typeof item === "string") consider(slot, item);
  }
  return best;
}

/**
 * Fills a layout, then measures it. Text that overflows its box steps down the type scale one step at a time, up to
 * MAX_STEPS. A slot that still overflows at the smallest step is refused by name, so the model shortens that slot.
 * Text is never cut: what the model wrote is what the board shows.
 */
export async function fillLayoutMeasured(layoutId: string, input: FillInput, measure: Measure): Promise<FillResult> {
  const layout = findLayout(layoutId);
  if (!layout) return fillLayout(layoutId, input);
  const extra: Record<string, number> = {};
  const limit = layout.slots.length * MAX_STEPS + 2;
  for (let round = 0; round < limit; round += 1) {
    const result = fillLayout(layoutId, input, extra);
    if (!result.ok) return result;
    const overflowing = await measure(result);
    if (overflowing.length === 0) return result;
    let stepped = false;
    for (const { id, need, room } of overflowing) {
      const found = slotOf(layout, input, wordsOf(result.root, id));
      const slot = found?.slot;
      if (!slot) return { ok: false, layout: layout.id, errors: [`${id} does not fit its box, and the layout has no slot for it. Shorten the text that ${layout.id} shows in ${id}.`] };
      const now = result.steps[slot.name] ?? 0;
      if (now >= MAX_STEPS) {
        const length = found?.value.length ?? 0;
        const cut = Math.min(length, Math.ceil(length * (1 - room / Math.max(need, 1))) + 1);
        return { ok: false, layout: layout.id, errors: [`${slot.name} does not fit even at the smallest type size. Cut about ${cut} characters from it (it is ${length} characters now).`] };
      }
      extra[slot.name] = now + 1;
      stepped = true;
    }
    if (!stepped) return result;
  }
  return { ok: false, layout: layout.id, errors: [`${layout.id} does not fit its box after every type step. Shorten the longest text.`] };
}
