/**
 * Chooses layouts and a theme from facts about a brief, in code, so the model does not have to decide rhythm.
 * Deterministic: the same facts and title always give the same sequence. A deck never repeats a layout in a row,
 * alternates dense and open slides after the cover, and ends on the closing ask.
 */
import { LAYOUTS, findLayout } from './catalogue';
import { THEMES, themeById } from './themes';
import type { Layout, Mood, SizeKey } from './types';

export interface BriefFacts {
  kind: 'deck' | 'report' | 'poster' | 'social' | 'phone' | 'web' | 'dashboard' | 'price' | 'certificate';
  /** Slides in a deck, from 4 to 20. Default 8. */
  slides?: number;
  /** Used only to vary choices between briefs. */
  title?: string;
  mood?: Mood;
  dark?: boolean;
  hasPictures?: boolean;
  hasNumbers?: boolean;
  hasQuote?: boolean;
  hasSteps?: boolean;
  hasChart?: boolean;
  hasTable?: boolean;
  hasPeople?: boolean;
  /** Price lists with two sections. */
  twoSections?: boolean;
}

export interface Choice {
  theme: string;
  steps: Array<{ layout: string; size: SizeKey }>;
}

function hash(s: string): number {
  let h = 2166136261;
  for (const ch of s) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return h >>> 0;
}

function themeFor(facts: BriefFacts, seed: number): string {
  const wanted: Mood = facts.mood ?? (facts.kind === 'deck' ? 'serious' : 'calm');
  const pool = THEMES.filter((t) => t.mood.includes(wanted) && (facts.dark === undefined || (t.mode === 'dark') === facts.dark));
  const usable = pool.length ? pool : THEMES.filter((t) => facts.dark === undefined || (t.mode === 'dark') === facts.dark);
  return (usable[seed % usable.length] ?? THEMES[0]!).id;
}

function slidePools(f: BriefFacts): { open: string[]; dense: string[] } {
  const open = ['slide-section', 'slide-statement', 'slide-big-number', 'slide-quote'];
  const dense = ['slide-comparison'];
  if (f.hasPictures) open.push('slide-picture-text-a', 'slide-picture-text-b');
  if (f.hasNumbers) dense.push('slide-three-numbers');
  if (f.hasSteps) dense.push('slide-timeline', 'slide-process');
  if (f.hasChart) dense.push('slide-chart-takeaway');
  if (f.hasTable) dense.push('slide-table');
  if (f.hasPeople) open.push('slide-team');
  if (f.hasQuote === false) open.splice(open.indexOf('slide-quote'), 1);
  return { open, dense };
}

function deckSteps(f: BriefFacts, seed: number): string[] {
  const total = Math.min(20, Math.max(4, f.slides ?? 8));
  const cover = f.hasPictures ? 'slide-cover-split' : ['slide-cover-centre', 'slide-cover-bleed'][seed % 2]!;
  const pools = slidePools(f);
  const seq: string[] = [cover];
  const used = new Map<string, number>();
  for (let i = 0; i < total - 2; i++) {
    const wantDense = i % 2 === 0;
    const primary = wantDense ? pools.dense : pools.open;
    const other = wantDense ? pools.open : pools.dense;
    const last = seq[seq.length - 1];
    const pick = (list: string[]) => {
      const fresh = list.filter((id) => id !== last && !used.has(id));
      if (fresh.length) return fresh[(seed + i) % fresh.length]!;
      const least = [...list.filter((id) => id !== last)].sort((a, b) => (used.get(a) ?? 0) - (used.get(b) ?? 0));
      return least[0];
    };
    const next = pick(primary) ?? pick(other) ?? 'slide-statement';
    used.set(next, (used.get(next) ?? 0) + 1);
    seq.push(next);
  }
  seq.push('slide-closing-ask');
  return seq;
}

/** A layout for a single-board brief: picks by the facts, then falls back to the first layout of the family. */
function singleLayout(f: BriefFacts): string {
  switch (f.kind) {
    case 'report': return f.hasChart && f.hasTable ? 'report-chart' : f.hasNumbers ? 'report-summary' : 'report-memo';
    case 'poster': return f.hasPictures ? 'poster-picture' : f.hasQuote ? 'poster-quote' : f.hasNumbers ? 'poster-offer' : f.hasSteps ? 'poster-agenda' : 'poster-event';
    case 'social': return f.hasQuote ? 'social-quote' : f.hasNumbers ? 'social-stat' : f.hasSteps ? 'social-tips' : 'social-announce';
    case 'phone': return f.hasPictures && f.hasNumbers ? 'phone-detail' : f.hasSteps ? 'phone-settings' : f.hasNumbers ? 'phone-activity' : 'phone-welcome';
    case 'web': return f.hasQuote ? 'web-proof' : f.hasSteps ? 'web-steps' : f.hasNumbers ? 'web-proof' : 'web-hero';
    case 'dashboard': return f.hasChart ? 'dashboard-overview' : 'dashboard-status';
    case 'price': return f.twoSections ? 'price-menu' : 'price-list';
    case 'certificate': return f.mood === 'playful' || f.mood === 'bold' ? 'certificate-award' : 'certificate-classic';
    case 'deck': return 'slide-cover-centre';
  }
}

const SIZE_FOR_KIND: Record<BriefFacts['kind'], SizeKey> = {
  deck: 'slide', report: 'page', poster: 'poster', social: 'square', phone: 'phone', web: 'web', dashboard: 'screen', price: 'page', certificate: 'page-landscape',
};

/** Chooses the layouts and the theme for a brief. Pure and deterministic. */
export function choose(facts: BriefFacts): Choice {
  const seed = hash(`${facts.kind}|${facts.title ?? ''}`);
  const theme = themeFor(facts, seed);
  if (facts.kind === 'deck') {
    return { theme, steps: deckSteps(facts, seed).map((layout) => ({ layout, size: 'slide' as const })) };
  }
  const layout = singleLayout(facts);
  return { theme, steps: [{ layout, size: SIZE_FOR_KIND[facts.kind] }] };
}

/** The layout a choice names, if it exists in the catalogue. */
export function layoutOf(id: string): Layout | undefined {
  return findLayout(id);
}

export { LAYOUTS, themeById };
