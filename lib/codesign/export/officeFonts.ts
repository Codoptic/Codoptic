/**
 * One font per role for a file that people open in PowerPoint or Keynote, on a Mac or a Windows PC. The theme's stack is
 * replaced by the single name, so the measure and the file use the same font. A serif display face becomes Georgia, a
 * sans one Arial, and mono Courier New. LibreOffice draws the same names, so the drawn file matches what was measured.
 */
import type { Design, Token } from '../types';

const ROLE_FONTS: Record<string, (value: string) => string> = {
  'font-display': (value) => (/serif/i.test(value) && !/sans-serif\s*$/i.test(value) ? 'Georgia' : 'Arial'),
  'font-sans': () => 'Arial',
  'font-mono': () => 'Courier New',
};

/** The design with each font token set to one Office font name. Other tokens and boards are unchanged. */
export function officeFontDesign(design: Design): Design {
  const tokens = design.tokens.map((t: Token) => {
    const pick = ROLE_FONTS[t.name];
    if (t.kind !== 'font' || !pick) return t;
    return { ...t, value: `"${pick(String(t.value))}"` };
  });
  return { ...design, tokens };
}
