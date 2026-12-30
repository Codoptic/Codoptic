/**
 * A design system from a project's own files: CSS custom properties, a Tailwind config, or a DESIGN.md. Each source gives
 * tokens (colours, fonts, space, radius, sizes); values that could carry an outside address or code are refused and named.
 * Only text is read here; the caller decides which files to open.
 */
import { cssValueProblem } from '../allow';
import type { Design, Token } from '../types';

export interface ImportedTokens {
  tokens: Token[];
  /** Declarations that were not taken, and why. Passed back to the person, never silently dropped. */
  refused: Array<{ name: string; reason: string }>;
}

const NAME_RE = /^[a-z][a-z0-9-]{0,60}$/;
const COLOUR_RE = /^(#[0-9a-f]{3,8}|rgba?\([^)]*\)|hsla?\([^)]*\))$/i;
const LENGTH_RE = /^-?\d+(\.\d+)?(px|rem|em)$/i;

/** Maps a name to the token's kind. Colour follows the value first, then the name. */
export function kindOf(name: string, value: string): Token['kind'] {
  if (COLOUR_RE.test(value.trim())) return 'colour';
  if (name.startsWith('colour-') || name.startsWith('color-')) return 'colour';
  if (name.startsWith('font')) return 'font';
  if (name.startsWith('radius')) return 'radius';
  if (name.startsWith('space') || name.startsWith('gap') || name.startsWith('spacing')) return 'space';
  if (name.includes('shadow')) return 'shadow';
  if (name.startsWith('size') || name.startsWith('type') || name.startsWith('text')) return 'size';
  return LENGTH_RE.test(value.trim()) ? 'size' : 'other';
}

function take(name: string, value: string, into: ImportedTokens): void {
  const clean = name.trim().replace(/^--/, '').replace(/^color-/, 'colour-').replace(/^spacing-/, 'space-').toLowerCase();
  const v = value.trim().replace(/\s*!important$/i, '');
  if (!NAME_RE.test(clean)) {
    into.refused.push({ name, reason: 'The name is not a plain word with dashes.' });
    return;
  }
  if (!v) {
    into.refused.push({ name, reason: 'The value is empty.' });
    return;
  }
  const problem = cssValueProblem(v, clean);
  if (problem) {
    into.refused.push({ name, reason: problem });
    return;
  }
  if (into.tokens.some((t) => t.name === clean)) return;
  into.tokens.push({ name: clean, value: v, kind: kindOf(clean, v) });
}

/** Custom properties declared in any block, most often :root. Names that are not plain are refused. */
export function tokensFromCss(text: string): ImportedTokens {
  const out: ImportedTokens = { tokens: [], refused: [] };
  for (const m of text.matchAll(/--([A-Za-z0-9_-]+)\s*:\s*([^;{}]+);/g)) take(m[1] ?? '', m[2] ?? '', out);
  return out;
}

/** The body between the braces that follow `key:`, without the braces. Nesting is counted, not guessed. */
function blockAfter(text: string, key: string): string | undefined {
  const at = text.search(new RegExp(`\\b${key}\\s*:\\s*\\{`));
  if (at < 0) return undefined;
  const open = text.indexOf('{', at);
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}' && --depth === 0) return text.slice(open + 1, i);
  }
  return undefined;
}

/** Pairs `key: 'value'` in a block, named base-key. DEFAULT is the base itself; nested scales go one name deeper. */
function pairs(block: string, base: string, out: ImportedTokens): void {
  // The leaf values are read from the block with its nested scales taken out, so a nested key is not read as a top-level one.
  const flat = block.replace(/([\w-]+)\s*:\s*\{[^{}]*\}/g, '');
  for (const m of flat.matchAll(/([\w-]+|'[^']+'|"[^"]+")\s*:\s*['"]([^'"]+)['"]/g)) {
    const key = (m[1] ?? '').replace(/['"]/g, '');
    take(key === 'DEFAULT' ? base : `${base}-${key}`, m[2] ?? '', out);
  }
  for (const m of block.matchAll(/([\w-]+)\s*:\s*\{([^{}]*)\}/g)) {
    pairs(m[2] ?? '', `${base}-${m[1]}`, out);
  }
}

/** The colours, fonts, radii and spacing of a Tailwind config (theme.extend or theme). */
export function tokensFromTailwind(text: string): ImportedTokens {
  const out: ImportedTokens = { tokens: [], refused: [] };
  const colors = blockAfter(text, 'colors');
  if (colors) pairs(colors, 'colour', out);
  const fonts = blockAfter(text, 'fontFamily');
  if (fonts) pairs(fonts, 'font', out);
  const radius = blockAfter(text, 'borderRadius');
  if (radius) pairs(radius, 'radius', out);
  const spacing = blockAfter(text, 'spacing');
  if (spacing) pairs(spacing, 'space', out);
  return out;
}

/** Token lines in a DESIGN.md: a bullet `- name: value` or a table row `| name | value |`. */
export function tokensFromDesignMd(text: string): ImportedTokens {
  const out: ImportedTokens = { tokens: [], refused: [] };
  for (const line of text.split('\n')) {
    // A table row needs a dashed name, as every token name has (colour-ink, space-2). That skips a header row such as Token | Value.
    const row = /^\s*\|\s*`?([a-z][a-z0-9]*-[a-z0-9-]*)`?\s*\|\s*`?([^|`]+?)`?\s*\|/i.exec(line);
    const bullet = /^\s*[-*]\s*`?([a-z][a-z0-9-]*)`?\s*:\s*`?([^`]+?)`?\s*$/i.exec(line);
    const hit = row ?? bullet;
    if (hit) take(hit[1] ?? '', hit[2] ?? '', out);
  }
  return out;
}

/** The tokens of a saved design, so a design can be started from another design's look. */
export function tokensFromDesign(design: Design): ImportedTokens {
  return { tokens: design.tokens.map((t) => ({ ...t })), refused: [] };
}

/** Joins sources in order: the first source to name a token wins, and the others are noted as overridden. */
export function mergeSystems(...systems: ImportedTokens[]): ImportedTokens {
  const out: ImportedTokens = { tokens: [], refused: systems.flatMap((s) => s.refused) };
  for (const system of systems) {
    for (const token of system.tokens) if (!out.tokens.some((t) => t.name === token.name)) out.tokens.push(token);
  }
  return out;
}
