/**
 * A letter, invoice, quote or minutes sent as a report with sections looks like a report: no date, no recipient, no signature.
 * The first try is answered with the recipe's fields, filled from what was sent, and no file is made. A second try with the
 * same name is accepted as it was sent.
 */
import { documentFromCall } from './forgiving';

const FORMS: { word: RegExp; recipe: string; fields: string }[] = [
  { word: /\bletter\b/i, recipe: 'letter', fields: 'from, to, date, subject, greeting, paragraphs, closing, signature, enclosed' },
  { word: /\binvoice\b/i, recipe: 'invoice', fields: 'title, number, date, dueDate, from, to, items, taxName, taxRate, payment, notes' },
  { word: /\bquote\b/i, recipe: 'quote', fields: 'title, number, date, validUntil, from, to, scope, items, taxRate, timeline, notIncluded' },
  { word: /\bminutes\b/i, recipe: 'minutes', fields: 'title, meeting, date, place, attendees, items, nextMeeting' },
];

const RETRY_MS = 30 * 60 * 1000;
const asked = new Map<string, number>();

const textsOf = (doc: Record<string, unknown>): string[] => {
  const pages = Array.isArray(doc.pages) ? doc.pages : [];
  const sections = Array.isArray(doc.sections) ? doc.sections : [];
  const out: string[] = [];
  for (const s of [...pages, ...sections]) {
    if (!s || typeof s !== 'object') continue;
    const o = s as Record<string, unknown>;
    if (Array.isArray(o.paragraphs)) out.push(...o.paragraphs.filter((p): p is string => typeof p === 'string'));
    if (Array.isArray(o.blocks)) for (const b of o.blocks) if (b && typeof b === 'object' && typeof (b as { text?: unknown }).text === 'string' && (b as { type?: unknown }).type === 'text') out.push((b as { text: string }).text);
  }
  return out;
};

/** The message to send back instead of making the file, or undefined when the document is fine as it is. */
export function letterRedirect(input: Record<string, unknown>, name: string, now = Date.now()): string | undefined {
  const doc = documentFromCall(input);
  if (!doc || typeof doc !== 'object') return undefined;
  const d = doc as Record<string, unknown>;
  // Already a letter, invoice, quote or minutes: as a recipe, as a form, or with its letter fields.
  if (input.recipe !== undefined || d.recipe !== undefined || d.form !== undefined || d.letter !== undefined) return undefined;
  const title = typeof d.title === 'string' ? d.title : '';
  const form = FORMS.find((f) => f.word.test(name) || f.word.test(title));
  if (!form) return undefined;
  const key = `${form.recipe}:${name.trim().toLowerCase()}`;
  const last = asked.get(key);
  if (last !== undefined && now - last < RETRY_MS) {
    asked.delete(key);
    return undefined;
  }
  asked.set(key, now);
  const paragraphs = textsOf(d);
  const filled = form.recipe === 'letter' ? ` Filled from what you sent: subject "${title || name}", ${paragraphs.length} paragraph(s).` : '';
  return `This is a ${form.recipe}, not a report. Nothing was made. Send it again as document.recipe.${form.recipe} with the fields ${form.fields}.${filled} Send the same name again to keep it as it is.`;
}
