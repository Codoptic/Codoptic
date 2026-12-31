/**
 * Reads what a small model meant when the shape of a slot is off but every word is there: a key figure sent as
 * "14 paying farms", a chart sent as the JSON of a chart, one figure in a list. Only the shape changes. No word or number is
 * added or dropped, and anything that cannot be read is left for the checks to name.
 */
import type { SlotSpec } from './types';

/** A figure and what it counts: "14 paying farms", "$2.4m raised to date", "6% more deposits". */
const FIGURE_FIRST = /^((?:[A-Z]{1,3}(?=[$€£¥]))?[$€£¥+\-−±~<>≈]{0,2}\d[\d.,]*(?:\s?(?:%|bn|[kKmMbB])(?![A-Za-z]))?\+?)\s*(?:[:–—-]\s*|\s)(\D.*)$/;
/** The other way round: "Paying farms: 14". */
const FIGURE_LAST = /^(\D.*?)\s*[:–—=]\s*([^\sA-Za-z\d]{0,2}\d\S*)$/;

type Pair = { value: string; label: string };

function pairFrom(text: string): Pair | undefined {
  const line = text.trim();
  const first = FIGURE_FIRST.exec(line);
  if (first) return { value: first[1]!.trim(), label: first[2]!.trim() };
  const last = FIGURE_LAST.exec(line);
  return last ? { value: last[2]!.trim(), label: last[1]!.trim() } : undefined;
}

function figureFrom(raw: unknown): unknown {
  if (typeof raw === 'string') return pairFrom(raw) ?? raw;
  if (Array.isArray(raw) && raw.length === 2 && raw.every((item) => typeof item === 'string' || typeof item === 'number')) return { value: String(raw[0]), label: String(raw[1]) };
  if (raw && typeof raw === 'object' && typeof (raw as { value?: unknown }).value === 'number') return { ...raw, value: String((raw as { value: number }).value) };
  return raw;
}

/** Text that is the JSON of an object or a list, read as one. Anything else comes back as it was. */
export function fromJsonText(raw: unknown): unknown {
  if (typeof raw !== 'string' || !/^\s*[[{][\s\S]*[\]}]\s*$/.test(raw)) return raw;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
}

export function forgiveShape(slot: SlotSpec, sent: unknown): unknown {
  if (slot.kind === 'text') return sent;
  const raw = fromJsonText(sent);
  if (slot.kind !== 'figure') return raw;
  if (slot.items) return Array.isArray(raw) ? raw.map(figureFrom) : raw;
  // One figure is wanted: a list of one is that one.
  return figureFrom(Array.isArray(raw) && raw.length === 1 ? raw[0] : raw);
}
