/**
 * The look of a Word file taken from a design: its fonts and colours, resolved to plain values first. A colour may be a token
 * (var(--name), followed through the design's tokens), a hex value, rgb() or hsl(), an oklch() value or a common name.
 * A colour that cannot be read is left out, so the file falls back to the nearest built-in look for that part.
 */
import { SAFE_FONTS, designTheme, themeFor, type Theme, type ThemeName } from '@/lib/documents/themes';
import type { Board, Design, DesignElement, DesignNode } from '../types';

const NAMED: Record<string, [number, number, number]> = {
  black: [0, 0, 0], white: [255, 255, 255], red: [255, 0, 0], green: [0, 128, 0], blue: [0, 0, 255], gray: [128, 128, 128],
  grey: [128, 128, 128], silver: [192, 192, 192], navy: [0, 0, 128], teal: [0, 128, 128], maroon: [128, 0, 0], olive: [128, 128, 0],
  purple: [128, 0, 128], orange: [255, 165, 0], yellow: [255, 255, 0], lime: [0, 255, 0], aqua: [0, 255, 255], fuchsia: [255, 0, 255],
};

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const toHex = (rgb: [number, number, number]): string => '#' + rgb.map((v) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0')).join('').toUpperCase();

function oklchToRgb(L: number, C: number, hue: number): [number, number, number] {
  const h = (hue * Math.PI) / 180;
  const a = C * Math.cos(h);
  const b = C * Math.sin(h);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const lin = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
  const gamma = (v: number) => (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);
  return lin.map((v) => clamp(gamma(clamp(v, 0, 1)), 0, 1) * 255) as [number, number, number];
}

function hslToRgb(hue: number, sat: number, light: number): [number, number, number] {
  const s = clamp(sat, 0, 1);
  const l = clamp(light, 0, 1);
  const k = (n: number) => (n + hue / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return [f(0) * 255, f(8) * 255, f(4) * 255];
}

/** A colour value as #RRGGBB, or undefined when it is not a colour this reader knows. Tokens are followed through the design. */
export function resolveColour(value: string | undefined, tokens: Design['tokens'] = [], depth = 0): string | undefined {
  if (!value || depth > 6) return undefined;
  const v = value.trim().toLowerCase();
  const token = /^var\(\s*--([a-z0-9_-]+)\s*(?:,[^)]*)?\)$/.exec(v);
  if (token) {
    const found = tokens.find((t) => t.name.toLowerCase() === token[1]);
    return found ? resolveColour(found.value, tokens, depth + 1) : undefined;
  }
  if (/^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.test(v)) {
    const h = v.slice(1);
    const full = h.length <= 4 ? h.slice(0, 3).split('').map((c) => c + c).join('') : h.slice(0, 6);
    return '#' + full.toUpperCase();
  }
  const args = (name: string) => {
    const m = new RegExp(`^${name}\\(([^)]*)\\)$`).exec(v);
    return m ? m[1]!.split(/[\s,/]+/).filter(Boolean) : null;
  };
  const rgb = args('rgba?');
  if (rgb && rgb.length >= 3) {
    const parts = rgb.slice(0, 3).map((p) => (p.endsWith('%') ? (parseFloat(p) / 100) * 255 : parseFloat(p)));
    return parts.some((p) => Number.isNaN(p)) ? undefined : toHex(parts as [number, number, number]);
  }
  const hsl = args('hsla?');
  if (hsl && hsl.length >= 3) {
    const [hue, sat, light] = [parseFloat(hsl[0]!), parseFloat(hsl[1]!) / 100, parseFloat(hsl[2]!) / 100];
    return [hue, sat, light].some((p) => Number.isNaN(p)) ? undefined : toHex(hslToRgb(hue, sat, light));
  }
  const ok = args('oklch');
  if (ok && ok.length >= 3) {
    const L = ok[0]!.endsWith('%') ? parseFloat(ok[0]!) / 100 : parseFloat(ok[0]!);
    const C = parseFloat(ok[1]!);
    const H = parseFloat(ok[2]!);
    return [L, C, H].some((p) => Number.isNaN(p)) ? undefined : toHex(oklchToRgb(L, C, H));
  }
  const named = NAMED[v];
  return named ? toHex(named) : undefined;
}

/** Relative luminance of a #RRGGBB colour, as WCAG defines it. */
export function luminance(hex: string): number {
  const channel = (i: number) => {
    const v = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
}

/** The contrast ratio of two #RRGGBB colours (1 to 21). */
export function contrastOf(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** The first family of a font stack that Word has, or the first family named, for a note. */
export function fontOf(stack: string | undefined): { face?: string; named?: string } {
  if (!stack) return {};
  const first = stack.split(',')[0]!.trim().replace(/^["']|["']$/g, '').trim();
  if (!first) return {};
  const known = SAFE_FONTS.find((f) => f.toLowerCase() === first.toLowerCase());
  return known ? { face: known } : { named: first };
}

/** A font stack as written: a token (var(--font-sans)) is followed through the design's tokens to its own stack. */
export function fontStack(value: string | undefined, tokens: Design['tokens'] = [], depth = 0): string | undefined {
  if (!value || depth > 6) return undefined;
  const token = /^var\(\s*--([a-z0-9_-]+)\s*(?:,[^)]*)?\)$/i.exec(value.trim());
  if (!token) return value;
  const found = tokens.find((t) => t.name.toLowerCase() === token[1]!.toLowerCase());
  return found ? fontStack(found.value, tokens, depth + 1) : undefined;
}

function firstElement(nodes: DesignNode[], test: (el: DesignElement) => boolean): DesignElement | undefined {
  for (const node of nodes) {
    if (!('tag' in node)) continue;
    if (test(node)) return node;
    const inner = firstElement(node.children as DesignNode[], test);
    if (inner) return inner;
  }
  return undefined;
}

export interface DesignLook {
  theme: Theme;
  /** Fonts the design names that are not Office fonts: Word is given the design's name, and the note says a substitute may show. */
  substituted: string[];
}

/**
 * The look of the chosen boards. Null when the design sets no font and no colour, so the nearest built-in look is used as before.
 * The base theme gives everything the design does not set (spacing, surfaces, rules).
 */
export function designWordLook(design: Design, boards: readonly Board[], base: ThemeName): DesignLook | null {
  const first = boards[0];
  if (!first) return null;
  const root = first.root.style;
  const tokens = design.tokens;
  const baseTheme = themeFor(base);
  const page = resolveColour(root['background-color'] ?? root.background, tokens);
  const ink0 = resolveColour(root.color, tokens);
  const headingEl = firstElement(first.root.children as DesignNode[], (el) => /^h[1-3]$/.test(el.tag));
  const headingColour = headingEl ? resolveColour(headingEl.style.color, tokens) : undefined;
  const accentToken = tokens.find((t) => /^(colour-|color-)?(accent|primary|brand)$/i.test(t.name));
  const accentElement = firstElement(first.root.children as DesignNode[], (el) => el.style['background-color'] !== undefined && resolveColour(el.style['background-color'], tokens) !== undefined && resolveColour(el.style['background-color'], tokens) !== page);
  const accent = (accentToken && resolveColour(accentToken.value, tokens)) || (accentElement && resolveColour(accentElement.style['background-color'], tokens)) || undefined;
  const body = fontOf(fontStack(root['font-family'], tokens));
  const heading = headingEl ? fontOf(fontStack(headingEl.style['font-family'], tokens)) : {};
  const named = [...new Set([body.named, heading.named].filter((n): n is string => n !== undefined))];
  // The design's own font name is written, so Word uses it where it is installed. Where it is not, Word shows a substitute: the note says so.
  const substituted = named.map((n) => `${n} is the design's font. Word shows it only where it is installed; elsewhere it shows a substitute. PDF keeps the exact look`);
  const set = page || ink0 || headingColour || accent || body.face || heading.face || body.named || heading.named;
  if (!set) return null;
  const dark = page !== undefined && Number.parseInt(page.slice(1, 3), 16) * 0.299 + Number.parseInt(page.slice(3, 5), 16) * 0.587 + Number.parseInt(page.slice(5, 7), 16) * 0.114 < 110;
  // The design's ink is used when it reads on the page; otherwise the light or dark ink that does.
  const ink = ink0 && (!page || contrastOf(ink0, page) >= 4.5) ? ink0 : page ? (dark ? '#E6EDF3' : '#12141C') : ink0;
  const theme = designTheme(base, {
    fonts: { body: body.face ?? body.named ?? baseTheme.fonts.body, heading: heading.face ?? heading.named ?? body.face ?? body.named ?? baseTheme.fonts.heading },
    colors: {
      page: page ?? baseTheme.colors.page,
      ink: ink ?? (dark ? '#E6EDF3' : baseTheme.colors.ink),
      heading: headingColour,
      accent: accent ?? baseTheme.colors.accent,
      muted: dark ? '#9AA7B4' : baseTheme.colors.muted,
      surface: dark ? '#18222B' : baseTheme.colors.surface,
      rule: dark ? '#2A3947' : baseTheme.colors.rule,
      onAccent: baseTheme.colors.onAccent,
    },
  });
  return { theme, substituted };
}

