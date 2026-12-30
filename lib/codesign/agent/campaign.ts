/**
 * Campaigns: the sizes of one thing in a social plan share one set of words. A plan that does not name a campaign still gets
 * one when its boards say the same thing (their purposes share most of their words). The first board of a campaign is written
 * first; its headline, body and button then go to the others, cut to fit their slots. A series ("tip one", "tip two") says
 * different things, so it stays apart. Pure.
 */
import { capacityAt, MAX_STEPS } from '../layouts/scale';
import type { Layout, TextSlot } from '../layouts/types';
import type { PlanBoard, SharedWords } from './plan';

/** The share of words two purposes must have in common to be one thing. */
const SAME_THING = 0.6;
const STOP = new Set(['the', 'a', 'an', 'of', 'on', 'in', 'for', 'and', 'to', 'with', 'our', 'your', 'is', 'are', 'at', 'from', 'now', 'new', 'this', 'that']);

/** The words that say what a purpose is about. */
export function topicWords(purpose: string): Set<string> {
  return new Set(purpose.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !STOP.has(w)));
}

/** Two purposes say one thing when most of their words are the same. */
export function sameThing(a: string, b: string): boolean {
  const x = topicWords(a);
  const y = topicWords(b);
  const union = new Set([...x, ...y]).size;
  if (union === 0) return false;
  const common = [...x].filter((w) => y.has(w)).length;
  return common / union >= SAME_THING;
}

/** Boards that say one thing, and have no campaign of their own, share a campaign id. Boards with a campaign keep theirs. */
export function groupCampaigns(boards: PlanBoard[], kind: string): PlanBoard[] {
  if (kind !== 'social') return boards;
  const out = boards.map((b) => ({ ...b }));
  const taken = new Set<number>();
  let k = 0;
  out.forEach((b, i) => {
    if (b.campaign || taken.has(i)) return;
    const members = [i];
    for (let j = i + 1; j < out.length; j += 1) if (!out[j]!.campaign && !taken.has(j) && sameThing(b.purpose, out[j]!.purpose)) members.push(j);
    if (members.length < 2) return;
    k += 1;
    for (const m of members) {
      taken.add(m);
      out[m] = { ...out[m]!, campaign: `auto-${k}` };
    }
  });
  return out;
}

const HEADLINE = ['title', 'heading'];
const BODY = ['subtitle', 'lead', 'body', 'description', 'text'];
const BUTTON = ['action', 'button', 'cta'];

function textSlot(layout: Layout, names: string[]): TextSlot | undefined {
  return layout.slots.find((s): s is TextSlot => s.kind === 'text' && !s.choices && names.includes(s.name));
}

/** The shared words a board's content says: its headline, its body and its button, when the layout has them. */
export function sharedWordsFrom(layout: Layout, content: Record<string, unknown>): SharedWords | undefined {
  const pick = (names: string[]): string | undefined => {
    const slot = textSlot(layout, names);
    const v = slot ? content[slot.name] : undefined;
    return typeof v === 'string' && v.trim() ? v.trim() : undefined;
  };
  const out: SharedWords = {};
  const headline = pick(HEADLINE);
  const body = pick(BODY);
  const button = pick(BUTTON);
  if (headline) out.headline = headline;
  if (body) out.body = body;
  if (button) out.button = button;
  return Object.keys(out).length ? out : undefined;
}

/** The words cut to a limit: whole words, with no added marks. Text within the limit is kept as it is. */
export function cutToFit(text: string, cap: number): string {
  if (text.length <= cap) return text;
  const cut = text.slice(0, cap);
  const at = cut.lastIndexOf(' ');
  return (at > 0 ? cut.slice(0, at) : cut).replace(/[\s,;:–—-]+$/, '');
}

/** The content with the campaign's words in the slots they belong to, cut to fit each slot. Other slots are kept. */
export function applySharedWords(layout: Layout, content: Record<string, unknown>, words: SharedWords): Record<string, unknown> {
  const out: Record<string, unknown> = { ...content };
  const put = (names: string[], value: string | undefined) => {
    const slot = textSlot(layout, names);
    if (!slot || !value) return;
    out[slot.name] = cutToFit(value, capacityAt(slot.max, MAX_STEPS));
  };
  put(HEADLINE, words.headline);
  put(BODY, words.body);
  put(BUTTON, words.button);
  return out;
}
