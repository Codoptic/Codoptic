/**
 * Maps the slot names a writer uses to the names a layout really has. "headline" on a layout with one free title slot is the
 * title; "button" is the action. A name with no single free slot that fits is left out with a note, never refused: the board
 * is drawn with the slots it has. Pure.
 */
import type { Layout } from '../layouts/types';

/** Other names a writer uses, and the layout slot names each one may land on, in order. */
const TEXT_TARGETS: Record<string, string[]> = {
  headline: ['title', 'heading'],
  heading: ['title', 'heading'],
  h1: ['title'],
  name: ['title'],
  header: ['title'],
  subtitle: ['subtitle', 'lead', 'subhead'],
  subhead: ['subtitle', 'lead', 'subhead'],
  subheading: ['subtitle', 'lead', 'subhead'],
  subheadline: ['subtitle', 'lead', 'subhead'],
  tagline: ['subtitle', 'lead'],
  strapline: ['subtitle', 'lead'],
  intro: ['lead', 'subtitle'],
  body: ['body', 'lead', 'text', 'description', 'detail'],
  text: ['body', 'lead', 'text', 'description', 'detail'],
  description: ['body', 'lead', 'description', 'detail'],
  copy: ['body', 'lead', 'text'],
  paragraph: ['body', 'lead', 'text'],
  summary: ['body', 'lead'],
  detail: ['lead', 'body', 'detail'],
  cta: ['action', 'button', 'cta'],
  button: ['action', 'button', 'cta'],
  calltoaction: ['action', 'button', 'cta'],
  action: ['action', 'button', 'cta'],
};

const LIST_ALIASES = new Set(['items', 'bullets', 'bulletpoints', 'points', 'list', 'steps']);

const keyOf = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]/g, '');

export interface SlotNameResult {
  content: Record<string, unknown>;
  notes: string[];
}

/** The content with each name made to fit a slot of the layout, and one note per change. Names that fit nothing are dropped. */
export function mapSlotNames(layout: Layout, content: Record<string, unknown>): SlotNameResult {
  const known = new Set(layout.slots.map((s) => s.name));
  const out: Record<string, unknown> = {};
  const notes: string[] = [];
  for (const [key, value] of Object.entries(content)) if (known.has(key)) out[key] = value;

  for (const [key, value] of Object.entries(content)) {
    if (known.has(key)) continue;
    const alias = keyOf(key);
    const taken = (slotName: string) => slotName in out || slotName in content;
    const free = layout.slots.filter((slot) => {
      if (taken(slot.name)) return false;
      if (LIST_ALIASES.has(alias)) return slot.kind === 'list';
      const targets = TEXT_TARGETS[alias];
      return slot.kind === 'text' && !!targets && targets.includes(slot.name);
    });
    // The target is named when exactly one free slot fits. Two free slots would be a guess, so the name is left out.
    const single = free.length === 1 ? free[0] : undefined;
    if (single) {
      out[single.name] = value;
      notes.push(`"${key}" is used as ${single.name} on ${layout.id}.`);
    } else {
      notes.push(`"${key}" is not a slot of ${layout.id}, so it is left out. The slots are: ${layout.slots.map((s) => s.name).join(', ')}.`);
    }
  }
  return { content: out, notes };
}
