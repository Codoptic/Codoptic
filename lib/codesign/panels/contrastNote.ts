/**
 * The contrast of a text colour against the colour behind it, in words, for the colour field. Pure: it reads the same colour
 * rules as the Checks tab, so the two never disagree. Returns null when either colour cannot be read (then nothing is shown).
 */
import { contrastRatio, resolveColour } from '../checks/colour';
import type { Token } from '../types';

export function contrastNote(text: string | undefined, behind: string | undefined, tokens: Token[]): string | null {
  const fg = resolveColour(text, tokens);
  const bg = resolveColour(behind, tokens);
  if (!fg || !bg) return null;
  const ratio = contrastRatio(fg, bg);
  const shown = `${ratio.toFixed(1)}:1`;
  if (ratio >= 4.5) return `Contrast ${shown} on its background. Good for small text.`;
  if (ratio >= 3) return `Contrast ${shown} on its background. Only good for large text; small text needs 4.5:1.`;
  return `Contrast ${shown} on its background. Too low to read; small text needs 4.5:1.`;
}
