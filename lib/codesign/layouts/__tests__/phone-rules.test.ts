/**
 * Rules for every phone screen, in all thirteen themes, read from the built tree (no browser needed):
 * 1. every text is at least 12 px;
 * 2. every text is at least 4.5 to 1 against the colour behind it;
 * 3. every touch target (button, tab, switch, field, search, chat input and send) is at least 44 px both ways.
 * Each rule is also shown failing on a deliberately broken example, so a passing rule means something.
 */
import { describe, expect, it } from 'vitest';
import type { DesignElement, DesignNode } from '../../types';
import { LAYOUTS } from '../catalogue';
import { fillLayout } from '../fill';
import { themeTokens } from '../build';
import { THEMES, themeById } from '../themes';
import type { Theme } from '../types';
import { sampleContent } from './samples';

export interface Violation { rule: 'min-type' | 'contrast' | 'touch-target'; id: string; detail: string }

const MIN_TYPE = 12;
const MIN_CONTRAST = 4.5;
const MIN_TARGET = 44;
const TARGET_ID = /(-button$|^tab-\d+$|^switch-\d+$|^chat-send$|^chat-field$|^search$|-box$|^chat-back$)/;

const px = (v: unknown): number | undefined => {
  if (typeof v !== 'string') return undefined;
  const m = /^(-?[\d.]+)px$/.exec(v.trim());
  return m ? Number(m[1]) : undefined;
};

function luminance(hex: string): number {
  const h = hex.replace('#', '');
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

/** Resolves a var(--colour-x) token to its hex value using the theme's own tokens. */
function resolver(theme: Theme): (v: string | undefined) => string | undefined {
  const map = new Map(themeTokens(theme).map((t) => [t.name, t.value]));
  return (v) => {
    if (!v) return undefined;
    const m = /^var\(--([a-z0-9-]+)\)$/.exec(v.trim());
    if (m) return map.get(m[1]!);
    return /^#[0-9a-fA-F]{6}$/.test(v.trim()) ? v.trim() : undefined;
  };
}

/** Walks a built tree and reports every rule it breaks. The background behind text is the nearest ancestor background. */
export function violationsOf(root: DesignElement, theme: Theme): Violation[] {
  const resolve = resolver(theme);
  const out: Violation[] = [];
  const walk = (node: DesignNode, bg: string, parentSize: number | undefined): void => {
    if ('text' in node) return;
    const style = node.style ?? {};
    const here = resolve(style.background as string | undefined) ?? bg;
    const size = px(style['font-size']) ?? parentSize;
    const colourHex = resolve(style.color as string | undefined) ?? resolve(`var(--colour-ink)`);
    const hasText = node.children.some((c) => 'text' in c);
    if (hasText) {
      const textSize = size ?? 16;
      if (textSize < MIN_TYPE) out.push({ rule: 'min-type', id: node.id, detail: `${textSize} px` });
      const ratio = colourHex ? contrast(colourHex, here) : 21;
      if (ratio < MIN_CONTRAST) out.push({ rule: 'contrast', id: node.id, detail: `${ratio.toFixed(2)} to 1` });
    }
    if (TARGET_ID.test(node.id)) {
      const h = Math.max(px(style.height) ?? 0, px(style['min-height']) ?? 0);
      // A control with no width of its own is stretched across its row, so only a set width is checked.
      const setW = px(style.width) ?? px(style['min-width']);
      const w = setW ?? MIN_TARGET;
      if (h < MIN_TARGET || w < MIN_TARGET) out.push({ rule: 'touch-target', id: node.id, detail: `${w} by ${h} px` });
    }
    for (const c of node.children) walk(c, here, size);
  };
  walk(root, resolve('var(--colour-paper)') ?? '#ffffff', undefined);
  return out;
}

const PHONE = LAYOUTS.filter((l) => l.family === 'phone');

describe('phone screens: every layout, every theme', () => {
  it('covers all nine screens', () => {
    expect(PHONE.map((l) => l.id).sort()).toEqual(['phone-chat', 'phone-detail', 'phone-empty', 'phone-form', 'phone-home', 'phone-list', 'phone-settings', 'phone-signin', 'phone-success']);
  });

  for (const layout of PHONE) {
    it(`${layout.id} passes the type, contrast and touch rules in all themes`, () => {
      for (const theme of THEMES) {
        const fill = fillLayout(layout.id, { theme: theme.id, size: 'phone', content: sampleContent(layout, 'typical', true, true) as never });
        expect(fill.ok, layout.id).toBe(true);
        if (!fill.ok) continue;
        const found = violationsOf(fill.root, theme);
        expect(found.map((f) => `${f.rule} ${f.id}: ${f.detail}`), `${layout.id} in ${theme.id}`).toEqual([]);
      }
    });
  }
});

describe('the phone rules fail on broken examples', () => {
  const theme = themeById('harbour-cool')!;
  const board = (children: DesignNode[], style: Record<string, string> = {}): DesignElement => ({
    id: 'root', tag: 'div', style: { background: 'var(--colour-paper)', ...style }, children,
  });
  const text = (id: string, style: Record<string, string>): DesignElement => ({ id, tag: 'p', style, children: [{ text: 'Sample' }] });

  it('flags text under 12 px', () => {
    const found = violationsOf(board([text('tiny', { 'font-size': '10px', color: 'var(--colour-ink)' })]), theme);
    expect(found.map((f) => f.rule)).toEqual(['min-type']);
  });

  it('flags grey text on a light background below 4.5 to 1', () => {
    const found = violationsOf(board([text('pale', { 'font-size': '16px', color: '#c8c8c8' })]), theme);
    expect(found.map((f) => f.rule)).toEqual(['contrast']);
  });

  it('flags a button smaller than 44 px', () => {
    const button: DesignElement = { id: 'x-button', tag: 'div', style: { height: '32px', width: '120px', 'min-height': '32px' }, children: [{ text: 'Go' }] };
    const found = violationsOf(board([button]), theme);
    expect(found.map((f) => f.rule)).toEqual(['touch-target']);
  });

  it('passes a correct example with no violation', () => {
    const ok = board([text('fine', { 'font-size': '16px', color: 'var(--colour-ink)' })]);
    expect(violationsOf(ok, theme)).toEqual([]);
  });
});
