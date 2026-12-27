import { USAGE_KINDS, type UsageKind } from '@/lib/analytics/types';

/**
 * Colours for the drawn stages and charts. They mirror the tokens in app/globals.css (DESIGN.md), because a canvas cannot read a
 * CSS variable per frame. Kinds and models get their own hues here; the status colours stay reserved for status.
 */

export interface Ink {
  ground: string;
  panel: string;
  rule: string;
  muted: string;
  text: string;
  accent: string;
  /** Empty cells and faint marks. */
  empty: string;
}

const DARK_INK: Ink = { ground: '#11131c', panel: '#191c28', rule: '#2f3446', muted: '#a3a9bd', text: '#eceef6', accent: '#7d95ff', empty: '#23273a' };
const LIGHT_INK: Ink = { ground: '#ffffff', panel: '#f4f5f9', rule: '#d5d9e4', muted: '#565b6b', text: '#12141c', accent: '#1f3fe0', empty: '#eceef3' };

export function inkFor(dark: boolean): Ink {
  return dark ? DARK_INK : LIGHT_INK;
}

const KIND_HUE: Record<UsageKind, { dark: string; light: string }> = {
  chat: { dark: '#7d95ff', light: '#1f3fe0' },
  helper: { dark: '#ff9e54', light: '#a04400' },
  check: { dark: '#3fd0b8', light: '#08796a' },
  diagram: { dark: '#c49bff', light: '#6b3fc9' },
  research: { dark: '#ff7fb0', light: '#b0246b' },
  search: { dark: '#8fd16a', light: '#3c7a1c' },
  picture: { dark: '#ffd166', light: '#7a5600' },
  voice: { dark: '#6ec6ff', light: '#0b6aa8' },
  other: { dark: '#a3a9bd', light: '#565b6b' },
};

export function kindHue(kind: string, dark: boolean): string {
  const hue: { dark: string; light: string } = KIND_HUE[kind as UsageKind] ?? { dark: '#a3a9bd', light: '#565b6b' };
  return dark ? hue.dark : hue.light;
}

const MODEL_HUES = [
  { dark: '#ff9e54', light: '#a04400' },
  { dark: '#3fd0b8', light: '#08796a' },
  { dark: '#c49bff', light: '#6b3fc9' },
  { dark: '#ff7fb0', light: '#b0246b' },
  { dark: '#8fd16a', light: '#3c7a1c' },
  { dark: '#6ec6ff', light: '#0b6aa8' },
];

/** Models are ranked by use; the sixth and beyond share the last hue and are told apart by their label. */
export function modelHue(index: number, dark: boolean): string {
  const hue = MODEL_HUES[Math.min(index, MODEL_HUES.length - 1)] ?? MODEL_HUES[0]!;
  return dark ? hue.dark : hue.light;
}

export const KINDS_IN_ORDER: readonly UsageKind[] = USAGE_KINDS;
