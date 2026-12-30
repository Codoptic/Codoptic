/**
 * Finds the nearest known theme or layout for a name the model made up or put in the wrong family. A theme wins when its name,
 * feel, mood or mode shares a word with the one asked for (synonyms count: "neon" suits a loud or bright one). A layout wins
 * when its id or purpose shares a word with the board's purpose. Ties go to the chooser's suggestion, then to library order.
 * Pure: the same input always gives the same answer, and nothing here refuses anything.
 */
import { THEMES } from '../layouts/themes';
import { layoutsOf } from '../layouts/catalogue';
import type { Family, Layout, SizeKey } from '../layouts/types';

/** Words a person may use for a look, mapped to the words a theme's description uses. */
const THEME_SYNONYMS: Record<string, string[]> = {
  neon: ['bright', 'loud', 'vivid', 'playful'],
  fun: ['playful', 'friendly', 'loud', 'bright'],
  playful: ['friendly', 'loud', 'bright'],
  bold: ['loud', 'confident', 'contrast'],
  elegant: ['serif', 'calm', 'classic'],
  minimal: ['plain', 'quiet', 'calm'],
  corporate: ['clear', 'plain', 'financial'],
  night: ['dark', 'black', 'ink'],
  dark: ['night', 'black', 'ink'],
  light: ['paper', 'white'],
  warm: ['sand', 'clay', 'sunset'],
  cool: ['calm', 'quiet', 'teal'],
  natural: ['green', 'meadow', 'soft'],
  tech: ['technical', 'engineering', 'mono'],
  technical: ['mono', 'engineering', 'status'],
};

const words = (s: string): string[] => s.toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 1);

/** The nearest theme id for a name, or undefined when no word of it matches any theme. */
export function nearestTheme(requested: string): string | undefined {
  const asked = new Set(words(requested));
  for (const w of [...asked]) for (const syn of THEME_SYNONYMS[w] ?? []) asked.add(syn);
  if (asked.size === 0) return undefined;
  let best: { id: string; score: number } | undefined;
  for (const t of THEMES) {
    const bag = new Set(words([t.id, t.name, t.feel, t.mode, ...t.mood].join(' ')));
    const score = [...asked].filter((w) => bag.has(w)).length;
    if (score > 0 && (!best || score > best.score)) best = { id: t.id, score };
  }
  return best?.id;
}

export interface NearestLayoutInput {
  family: Family;
  /** The board's purpose and name: the words the layout should suit. */
  purpose: string;
  /** Layouts not to pick, such as the one just before on a deck. */
  avoid?: string[];
  /** The chooser's layout for this board: wins a tie. */
  suggested?: string;
  /** A size the board must come in, when one is known. Layouts that do not come in it rank lower. */
  size?: SizeKey;
}

/** The nearest layout of a family for a board's purpose. Always returns one when the family has any layout. */
export function nearestLayout(input: NearestLayoutInput): Layout | undefined {
  const all = layoutsOf(input.family);
  const avoid = new Set(input.avoid ?? []);
  const pool = all.filter((l) => !avoid.has(l.id));
  const list = pool.length ? pool : all;
  const asked = new Set(words(input.purpose));
  const scored = list.map((l, index) => {
    const bag = new Set(words(`${l.id} ${l.purpose}`));
    const overlap = [...asked].filter((w) => bag.has(w)).length;
    const sized = input.size && l.sizes.includes(input.size) ? 1 : 0;
    const chosen = l.id === input.suggested ? 1 : 0;
    return { l, index, rank: overlap * 4 + sized * 2 + chosen };
  });
  scored.sort((a, b) => b.rank - a.rank || a.index - b.index);
  return scored[0]?.l;
}
