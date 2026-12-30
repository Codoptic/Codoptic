/**
 * The three fonts Codesign ships: Inter, Source Serif 4 and JetBrains Mono, all under the SIL Open Font License 1.1. The files
 * are the npm packages already in the project, so nothing is downloaded. This module names them and says which files a design
 * needs. It is pure: the bytes are read on the server by fonts-read.ts.
 *
 * Only the faces a design uses are chosen: a family its stacks name, the weights its elements ask for (a static face takes the
 * weight the browser would pick for it), and the italic if one is used. Each face is a Latin or Latin-extended subset. A design's
 * own uploaded font with the same family name wins, so the bundled one is left out.
 */
import type { Design, DesignElement } from './types';

export const BUNDLED_FAMILIES = ['Inter', 'Source Serif 4', 'JetBrains Mono'] as const;

/** The Latin and Latin-extended unicode ranges of each package's subsets (as the packages declare them). */
const RANGES = {
  inter: { latin: "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD", 'latin-ext': "U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF" },
  serif: { latin: "U+20-7E, U+A0-FF, U+131, U+152-153, U+1D5-1D8, U+1DB-1DC, U+2BB-2BC, U+2C6, U+2DA, U+2DC, U+300-304, U+308-309, U+323, U+329, U+1EA0-1EA1, U+1EA4-1EAD, U+1EB8-1EB9, U+1EBE-1EC7, U+1ECC-1ECD, U+1ED0-1ED9, U+2002, U+2009, U+200B, U+2013-2014, U+2018-201A, U+201C-201E, U+2022, U+2026, U+202F, U+2032-2033, U+2039-203A, U+2044, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215", 'latin-ext': "U+20, U+A0, U+100-12B, U+12E-130, U+134-151, U+154-165, U+168-17F, U+18F, U+192, U+1A0-1A1, U+1AF-1B0, U+1CD-1DC, U+1E6-1E7, U+1F8-1F9, U+218-21B, U+237, U+251, U+259, U+261, U+2B0, U+2B2-2B3, U+2B7-2B8, U+2BC, U+2BE-2BF, U+2C7-2CC, U+2DD, U+2E1-2E3, U+300-301, U+303-304, U+306-30C, U+31B, U+323, U+326-329, U+32E, U+331, U+1D43, U+1D47-1D49, U+1D4D, U+1D4F-1D50, U+1D52, U+1D56-1D58, U+1D5B, U+1D9C, U+1DA0, U+1DBB, U+1E0C-1E0F, U+1E20-1E21, U+1E24-1E25, U+1E2A-1E2B, U+1E36-1E3B, U+1E3E-1E3F, U+1E42-1E49, U+1E5A-1E63, U+1E6C-1E6F, U+1E80-1E85, U+1E8E-1E8F, U+1E92-1E93, U+1E97, U+1E9E, U+1EF2-1EF9, U+2020, U+20A1, U+20A4, U+20A6-20A7, U+20A9, U+20AB, U+20AE, U+20B1-20B2, U+20B4-20B5, U+20B8-20BA, U+20BD, U+20BF, U+2113" },
  mono: { latin: "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD", 'latin-ext': "U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF" },
} as const;

/** The static Inter weights the themes and layouts use (650 is drawn as 700, the browser's own choice for it). */
export const INTER_WEIGHTS = [400, 500, 600, 700, 800] as const;

export type Subset = 'latin' | 'latin-ext';

export interface BundledFace {
  /** The id a face is known by: in a document, in a request, and as a key in the assets a document is given. */
  id: string;
  family: string;
  /** The CSS font-weight descriptor: one weight for a static face, a range for a variable face. */
  weight: string;
  style: 'normal' | 'italic';
  subset: Subset;
  /** The file, relative to the project's node_modules folder. */
  file: string;
  /** The unicode-range of the subset, so the browser picks this file for these characters only. */
  range: string;
}

interface FamilySpec {
  family: string;
  slug: string;
  /** Static faces have one file per weight; variable faces have one file for all weights. */
  weights: readonly number[] | null;
  variableWeight?: string;
  pkg: string;
  ranges: { latin: string; 'latin-ext': string };
  name: (weight: number | null, style: 'normal' | 'italic', subset: Subset) => string;
}

const FAMILIES: FamilySpec[] = [
  {
    family: 'Inter', slug: 'inter', weights: INTER_WEIGHTS, pkg: '@fontsource/inter', ranges: RANGES.inter,
    name: (w, style, subset) => `inter-${subset}-${w}-${style}.woff2`,
  },
  {
    family: 'Source Serif 4', slug: 'source-serif-4', weights: null, variableWeight: '200 900', pkg: '@fontsource-variable/source-serif-4', ranges: RANGES.serif,
    name: (_w, style, subset) => `source-serif-4-${subset}-wght-${style}.woff2`,
  },
  {
    family: 'JetBrains Mono', slug: 'jetbrains-mono', weights: null, variableWeight: '100 800', pkg: '@fontsource-variable/jetbrains-mono', ranges: RANGES.mono,
    name: (_w, style, subset) => `jetbrains-mono-${subset}-wght-${style}.woff2`,
  },
];

/** Every face Codesign can ship, in a fixed order. */
export const BUNDLED_FACES: readonly BundledFace[] = FAMILIES.flatMap((spec) =>
  (spec.weights ?? [null]).flatMap((weight) =>
    (['normal', 'italic'] as const).flatMap((style) =>
      (['latin', 'latin-ext'] as const).map((subset): BundledFace => ({
        id: `bundled-${spec.slug}-${weight ?? 'var'}-${style}-${subset}`,
        family: spec.family,
        weight: weight === null ? spec.variableWeight! : String(weight),
        style,
        subset,
        file: `${spec.pkg}/files/${spec.name(weight, style, subset)}`,
        range: spec.ranges[subset],
      })),
    ),
  ),
);

const BY_ID = new Map(BUNDLED_FACES.map((face) => [face.id, face] as const));

export function faceById(id: string): BundledFace | undefined {
  return BY_ID.get(id);
}

/**
 * The static weight the browser draws for a wanted weight, by the CSS font matching order: an exact match, then the nearest
 * heavier weight for a wanted weight of 500 or more, the nearest lighter one below 400, and the 400 to 500 band in between.
 */
export function staticWeightFor(wanted: number, available: readonly number[]): number {
  if (available.includes(wanted)) return wanted;
  const up = (from: number, to = Infinity) => available.filter((w) => w > from && w <= to).sort((a, b) => a - b)[0];
  const down = (from: number) => available.filter((w) => w < from).sort((a, b) => b - a)[0];
  if (wanted < 400) return down(wanted) ?? up(wanted)!;
  if (wanted > 500) return up(wanted) ?? down(wanted)!;
  return up(wanted, 500) ?? down(wanted) ?? up(500)!;
}

/** The CSS font-weight of a value, when it names one. */
export function weightOf(value: string): number | undefined {
  const s = value.trim().toLowerCase();
  if (s === 'normal') return 400;
  if (s === 'bold') return 700;
  const n = Number(s);
  return Number.isInteger(n) && n >= 1 && n <= 1000 ? n : undefined;
}

/** The family names a font-family value lists, without quotes, in order. */
export function familiesIn(stack: string): string[] {
  return stack.split(',').map((s) => s.trim().replace(/^["']|["']$/g, '').trim()).filter(Boolean);
}

function walkStyles(el: DesignElement, visit: (style: DesignElement['style']) => void): void {
  visit(el.style);
  for (const child of el.children) if ('tag' in child) walkStyles(child, visit);
}

/**
 * The bundled faces a design needs, in a fixed order. Empty when the design names none of the three families, or when it
 * uploads a font with the same family name.
 */
export function bundledFacesFor(design: Design): BundledFace[] {
  const stacks: string[] = [];
  for (const token of design.tokens) if (token.kind === 'font') stacks.push(token.value);
  const wanted = new Set<number>([400]);
  const styles = new Set<'normal' | 'italic'>(['normal']);
  for (const board of design.boards) {
    walkStyles(board.root, (style) => {
      if (style['font-family']) stacks.push(style['font-family']);
      const weight = style['font-weight'] === undefined ? undefined : weightOf(style['font-weight']);
      if (weight !== undefined) wanted.add(weight);
      if (style['font-style'] === 'italic' || style['font-style'] === 'oblique') styles.add('italic');
    });
  }
  const listed = new Set(stacks.flatMap((stack) => familiesIn(stack).map((f) => f.toLowerCase())));
  const uploaded = new Set(
    Object.values(design.assets)
      .filter((asset) => asset.mime === 'font/woff2')
      .map((asset) => (asset.family ?? asset.name.replace(/\.[A-Za-z0-9]+$/, '')).toLowerCase()),
  );
  const families = BUNDLED_FAMILIES.filter((f) => listed.has(f.toLowerCase()) && !uploaded.has(f.toLowerCase()));
  // A static family (Inter) keeps the weights its elements ask for; a variable face covers every weight in one file.
  const interWeights = new Set([...wanted].map((w) => staticWeightFor(w, INTER_WEIGHTS)));
  return BUNDLED_FACES.filter((face) => {
    if (!families.includes(face.family as (typeof BUNDLED_FAMILIES)[number])) return false;
    if (!styles.has(face.style)) return false;
    return face.family !== 'Inter' || interWeights.has(Number(face.weight));
  });
}

/** The @font-face rule for a face, with its bytes as a data address (the only address a frame or an export can load). */
export function faceCss(face: BundledFace, dataAddress: string): string {
  return `@font-face { font-family: "${face.family}"; src: url("${dataAddress}") format("woff2"); font-weight: ${face.weight}; font-style: ${face.style}; unicode-range: ${face.range}; }`;
}

/** The licence line an exported document carries, in its style block. */
export const OFL_COMMENT = '/* Inter, Source Serif 4 and JetBrains Mono: SIL Open Font License 1.1 (see THIRD_PARTY_NOTICES.md). */';
