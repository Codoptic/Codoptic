/**
 * Recipes for meeting minutes, invoices, quotes and project plans. Each takes named fields and draws a report. Totals
 * are worked out here in cents. A field nobody gave is left out, and the reply lists it once under "Check these".
 */
import type { DocumentModel, Page, Block } from './model';
import type { ThemeName } from './themes';
import { clean, itemsOf, linesOf, money, numberOf, paragraphsOf, partyLines, textBlock, type Loose, type RecipeResult } from './recipeFields';

const bullets = (items: string[]): Block => ({ type: 'bullets', items });

/**
 * The details at the top of an invoice or quote: a row of labels with their values (number, dates), then the sender and
 * the recipient side by side. A plain table, so it reads as a layout and not as a form. Missing values are left out.
 */
function detailBlocks(labelled: [string, string][], parties: [string, string[]][]): Block[] {
  const shown = labelled.filter(([, v]) => v);
  const blocks: Block[] = [];
  if (shown.length) blocks.push({ type: 'table', header: shown.map(([k]) => k), rows: [shown.map(([, v]) => v)], plain: true });
  const sides = parties.filter(([, lines]) => lines.length);
  if (sides.length) blocks.push({ type: 'table', header: sides.map(([k]) => k), rows: [sides.map(([, lines]) => lines.join('\n'))], plain: true });
  return blocks;
}

/** Adds a check once, in the order it was found. */
function note(checks: string[], what: string, missing: boolean): void {
  if (missing && !checks.includes(what)) checks.push(what);
}

export function formRecipe(name: 'minutes' | 'invoice' | 'quote' | 'plan', r: Loose, theme: ThemeName): RecipeResult {
  if (name === 'minutes') return minutesRecipe(r, theme);
  if (name === 'invoice') return invoiceRecipe(r, theme);
  if (name === 'quote') return quoteRecipe(r, theme);
  return planRecipe(r, theme);
}

function minutesRecipe(r: Loose, theme: ThemeName): RecipeResult {
  const title = clean(r.title) || clean(r.meeting);
  if (!title) return { ok: false, errors: ['minutes need a title or the name of the meeting'] };
  const items = itemsOf(r.items).map((i) => ({ heading: clean(i.heading), discussion: paragraphsOf(i.discussion), decision: clean(i.decision) })).filter((i) => i.heading && (i.discussion.length || i.decision));
  if (items.length === 0) return { ok: false, errors: ['minutes need at least one item with a heading and what was said or decided'] };
  const attendees = paragraphsOf(r.attendees);
  const actions = itemsOf(r.actions).map((a) => [clean(a.action), clean(a.owner), clean(a.due)]).filter((row) => row[0]);
  const checks: string[] = [];
  note(checks, 'the date of the meeting', !clean(r.date));
  note(checks, 'the attendees', attendees.length === 0);
  note(checks, 'an owner for each action', actions.some((row) => !row[1]));
  const pages: Page[] = items.map((i) => {
    const blocks: Block[] = i.discussion.map(textBlock);
    if (i.decision) blocks.push(textBlock(`Decision: ${i.decision}`));
    return { title: i.heading, blocks };
  });
  if (actions.length) pages.push({ title: 'Actions', blocks: [{ type: 'table', header: ['Action', 'Owner', 'Due'], rows: actions }] });
  const meeting = clean(r.meeting);
  const document: DocumentModel = {
    kind: 'report',
    form: 'minutes',
    title,
    theme,
    minutes: { meeting: meeting || undefined, date: clean(r.date) || undefined, place: clean(r.place) || undefined, attendees: attendees.length ? attendees : undefined, nextMeeting: clean(r.nextMeeting) || undefined },
    pages,
  };
  return { ok: true, document, checks };
}

/** Priced lines: an amount in cents for each line that has a description and a price; the others are counted and left out. */
function pricedLines(value: unknown): { lines: { description: string; quantity: string; unit: string; cents: number }[]; left: number } {
  const lines: { description: string; quantity: string; unit: string; cents: number }[] = [];
  let left = 0;
  for (const item of itemsOf(value)) {
    const description = clean(item.description);
    const quantity = numberOf(item.quantity);
    const unit = numberOf(item.unitPrice);
    const amount = numberOf(item.amount);
    const cents = quantity !== undefined && unit !== undefined ? Math.round(quantity * unit * 100) : amount !== undefined ? Math.round(amount * 100) : undefined;
    if (!description || cents === undefined) {
      left++;
      continue;
    }
    lines.push({ description, quantity: quantity !== undefined ? String(quantity) : '', unit: unit !== undefined ? money(Math.round(unit * 100)) : '', cents });
  }
  return { lines, left };
}

/** The price table: the lines, then the subtotal, the tax when there is a rate, and the total. Figures are text, so they print as dollars. */
function priceTable(lines: ReturnType<typeof pricedLines>['lines'], taxName: string, rate: number | undefined): { rows: (string | number)[][]; total: number; summary: number } {
  const subtotal = lines.reduce((sum, l) => sum + l.cents, 0);
  const tax = rate !== undefined ? Math.round((subtotal * rate) / 100) : undefined;
  const total = subtotal + (tax ?? 0);
  const rows: (string | number)[][] = lines.map((l) => [l.description, l.quantity, l.unit, money(l.cents)]);
  rows.push(['Subtotal', '', '', money(subtotal)]);
  if (tax !== undefined) rows.push([`${taxName} (${rate}%)`, '', '', money(tax)]);
  rows.push(['Total', '', '', money(total)]);
  // The subtotal and tax rows are quiet; the total is bold above a rule.
  return { rows, total, summary: tax !== undefined ? 3 : 2 };
}

function invoiceRecipe(r: Loose, theme: ThemeName): RecipeResult {
  const priced = pricedLines(r.items);
  if (priced.lines.length === 0) return { ok: false, errors: ['an invoice needs at least one item with a description and a price (amount, or quantity and unit price)'] };
  const title = clean(r.title) || 'Invoice';
  const rate = numberOf(r.taxRate);
  const taxName = clean(r.taxName) || 'Tax';
  const from = partyLines(r.from, ['name', 'address']);
  const to = partyLines(r.to, ['name', 'address']);
  const payment = paragraphsOf(r.payment);
  const checks: string[] = [];
  note(checks, 'invoice number', !clean(r.number));
  note(checks, 'due date', !clean(r.dueDate));
  note(checks, 'how to pay (account details)', payment.length === 0);
  note(checks, 'tax rate, if tax applies', rate === undefined);
  note(checks, 'your business name and address', from.length === 0);
  note(checks, 'the client name and address', to.length === 0);
  if (priced.left) note(checks, 'a price for an item, which is left out', true);
  const { rows, summary } = priceTable(priced.lines, taxName, rate);
  const blocks: Block[] = detailBlocks([['Invoice number', clean(r.number)], ['Date', clean(r.date)], ['Due date', clean(r.dueDate)]], [['From', from], ['To', to]]);
  blocks.push({ type: 'table', header: ['Item', 'Quantity', 'Unit price', 'Amount'], rows, summaryRows: summary });
  if (payment.length) blocks.push({ type: 'heading', text: 'How to pay', level: 2 }, ...payment.map(textBlock));
  const notes = paragraphsOf(r.notes);
  blocks.push(...notes.map(textBlock));
  return { ok: true, document: { kind: 'report', title, theme, pages: [{ blocks }] }, checks };
}

function quoteRecipe(r: Loose, theme: ThemeName): RecipeResult {
  const scope = paragraphsOf(r.scope);
  if (scope.length === 0) return { ok: false, errors: ['a quote needs the scope of the work in scope'] };
  const priced = pricedLines(r.items);
  if (priced.lines.length === 0) return { ok: false, errors: ['a quote needs at least one item with a description and a price'] };
  const title = clean(r.title) || 'Quote';
  const rate = numberOf(r.taxRate);
  const taxName = clean(r.taxName) || 'Tax';
  const timeline = paragraphsOf(r.timeline);
  const notIncluded = paragraphsOf(r.notIncluded);
  const from = partyLines(r.from, ['name', 'address']);
  const to = partyLines(r.to, ['name', 'address']);
  const checks: string[] = [];
  note(checks, 'quote number', !clean(r.number));
  note(checks, 'valid until date', !clean(r.validUntil));
  note(checks, 'tax rate, if tax applies', rate === undefined);
  note(checks, 'timeline', timeline.length === 0);
  note(checks, 'your business name and address', from.length === 0);
  note(checks, 'the client name', to.length === 0);
  if (priced.left) note(checks, 'a price for an item, which is left out', true);
  const pages: Page[] = [{ blocks: detailBlocks([['Quote number', clean(r.number)], ['Date', clean(r.date)], ['Valid until', clean(r.validUntil)]], [['From', from], ['For', to]]) }];
  pages.push({ title: 'Scope of work', blocks: scope.map(textBlock) });
  const price = priceTable(priced.lines, taxName, rate);
  pages.push({ title: 'Price', blocks: [{ type: 'table', header: ['Item', 'Quantity', 'Unit price', 'Amount'], rows: price.rows, summaryRows: price.summary }] });
  if (timeline.length) pages.push({ title: 'Timeline', blocks: [bullets(timeline)] });
  if (notIncluded.length) pages.push({ title: 'Not included', blocks: [bullets(notIncluded)] });
  return { ok: true, document: { kind: 'report', title, theme, pages }, checks };
}

function planRecipe(r: Loose, theme: ThemeName): RecipeResult {
  const summary = clean(r.summary);
  if (!summary) return { ok: false, errors: ['a plan needs a summary'] };
  const phases = itemsOf(r.phases).map((p) => ({ name: clean(p.name), dates: clean(p.dates), deliverables: paragraphsOf(p.deliverables) })).filter((p) => p.name);
  if (phases.length === 0) return { ok: false, errors: ['a plan needs at least one phase with a name'] };
  const risks = itemsOf(r.risks).map((x) => [clean(x.risk), clean(x.handling)]).filter((row) => row[0]);
  const next = linesOf(r.nextSteps);
  const owner = clean(r.owner);
  const checks: string[] = [];
  note(checks, 'dates for each phase', phases.some((p) => !p.dates));
  note(checks, 'who owns the plan', !owner);
  const summaryBlocks: Block[] = [textBlock(summary)];
  const goal = clean(r.goal);
  if (goal) summaryBlocks.push(textBlock(goal));
  const pages: Page[] = [{ title: 'Summary', blocks: summaryBlocks }];
  pages.push({ title: 'Phases', blocks: [{ type: 'table', header: ['Phase', 'Dates', 'Deliverables'], rows: phases.map((p) => [p.name, p.dates, p.deliverables.join('; ')]) }] });
  if (risks.length) pages.push({ title: 'Risks', blocks: [{ type: 'table', header: ['Risk', 'How it is handled'], rows: risks }] });
  if (next.length) pages.push({ title: 'Next steps', blocks: [bullets(next)] });
  return { ok: true, document: { kind: 'report', title: clean(r.title) || summary.slice(0, 60), theme, pages, ...(owner ? { subtitle: `Owner: ${owner}` } : {}) }, checks };
}

