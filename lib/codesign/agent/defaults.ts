/**
 * Defaults a board gets so an unstyled element still looks right: the root takes the design's text font, ink and paper, and
 * headings take the display font and a size for their level. A style that names a token the design does not have is reported,
 * because the browser would otherwise quietly use a default serif.
 */
import type { DesignElement, Token } from '../types';

const HEADING_SIZES: Record<string, { size: string; weight: string; line: string }> = {
  h1: { size: '64px', weight: '700', line: '1.05' },
  h2: { size: '44px', weight: '700', line: '1.1' },
  h3: { size: '28px', weight: '600', line: '1.2' },
};

const pick = (tokens: Token[], pattern: RegExp): string | undefined => tokens.find((t) => pattern.test(t.name))?.name;

/** Changes the tree in place. Returns one note for each token a style asked for that the design does not have. */
export function applyDefaults(root: DesignElement, tokens: Token[]): string[] {
  const names = new Set(tokens.map((t) => t.name));
  const body = pick(tokens, /^font-(body|sans|text)/) ?? pick(tokens, /^font-/);
  const display = pick(tokens, /^font-(display|heading|serif)/) ?? body;
  const ink = pick(tokens, /^colou?r-(ink|fg|text)$/);
  const paper = pick(tokens, /^colou?r-(paper|bg|background)$/);
  const missing = new Set<string>();

  const noteMissing = (style: Record<string, string>) => {
    for (const value of Object.values(style)) {
      for (const m of value.matchAll(/var\(--([a-z0-9-]+)\)/gi)) if (!names.has(m[1]!)) missing.add(m[1]!);
    }
  };

  const visit = (el: DesignElement, isRoot: boolean): void => {
    if (isRoot) {
      if (body && !el.style['font-family']) el.style['font-family'] = `var(--${body})`;
      if (ink && !el.style.color) el.style.color = `var(--${ink})`;
      if (paper && !el.style.background && !el.style['background-color']) el.style.background = `var(--${paper})`;
    }
    const heading = HEADING_SIZES[el.tag];
    if (heading) {
      if (display && !el.style['font-family']) el.style['font-family'] = `var(--${display})`;
      if (!el.style['font-size']) el.style['font-size'] = heading.size;
      if (!el.style['font-weight']) el.style['font-weight'] = heading.weight;
      if (!el.style['line-height']) el.style['line-height'] = heading.line;
    }
    noteMissing(el.style);
    for (const child of el.children) if ('tag' in child) visit(child, false);
  };
  visit(root, true);
  return [...missing].sort().map((name) => `The style uses --${name}, which is not a token of this design, so the browser used a default. Add the token, or use one that exists.`);
}
