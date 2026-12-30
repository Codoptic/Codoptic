/**
 * Reads the font names a rendered PDF embeds, and says where the render drew a different face from the one a theme
 * asked for. A LibreOffice render can substitute a face on the machine that made it; the report says so, not the file.
 */

/** Stand-ins that are metric-compatible with a requested face, so their use is not a substitution of look. */
const STANDINS: Record<string, string[]> = {
  Arial: ['Arial', 'LiberationSans', 'ArialMT'],
  Georgia: ['Georgia'],
  Tahoma: ['Tahoma', 'DejaVuSans'],
  Verdana: ['Verdana', 'DejaVuSans'],
  'Trebuchet MS': ['TrebuchetMS', 'Trebuchet'],
  'Arial Black': ['ArialBlack', 'Arial-Black'],
  'Times New Roman': ['TimesNewRoman', 'LiberationSerif'],
};

export interface FontFinding {
  requested: string;
  found: string;
}

/** Names of the fonts a PDF embeds, without the subset tag. */
export function embeddedFontNames(pdf: Buffer): string[] {
  const text = pdf.toString('latin1');
  const names = new Set<string>();
  for (const m of text.matchAll(/\/BaseFont\s*\/([A-Za-z0-9+_.-]+)/g)) names.add((m[1] ?? '').replace(/^[A-Z]{6}\+/, ''));
  return [...names];
}

/** For each requested face, a finding when the render drew a face that is neither the face nor its stand-in. */
export function renderedFontFindings(pdf: Buffer, requested: string[]): FontFinding[] {
  const embedded = embeddedFontNames(pdf);
  const out: FontFinding[] = [];
  for (const face of requested) {
    const accepted = (STANDINS[face] ?? [face.replace(/\s+/g, '')]).map((n) => n.toLowerCase());
    const drawn = embedded.filter((n) => !/^(Symbol|ZapfDingbats)/.test(n));
    const matched = drawn.some((n) => accepted.some((a) => n.toLowerCase().includes(a)));
    if (!matched && drawn.length) {
      const wrong = drawn.find((n) => !/liberation|dejavu/i.test(n)) ?? drawn[0]!;
      out.push({ requested: face, found: wrong });
    }
  }
  return out;
}
