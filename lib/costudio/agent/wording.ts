/**
 * Plain wording for a film: shot names a person can read, and spelling that follows the person's own words (Australian and
 * British by default, since the app has no language setting to read). Pure.
 */

const ROLE_WORDS = new Set(['hook', 'problem', 'product', 'proof', 'detail', 'call', 'opening', 'want', 'trouble', 'try', 'turn', 'ending', 'step', 'memory', 'tease', 'shot', 'scene', 'part', 'still', 'frame', 'picture', 'image']);
const GENERIC = /^(close[- ]?up|wide|shot|view|scene|image|picture|still|frame|detail|overhead|aerial)$/i;
const STOP = new Set(['of', 'with', 'on', 'in', 'at', 'while', 'as', 'and', 'by', 'under', 'over', 'inside', 'from', 'that', 'which', 'who', 'to', 'for', 'near', 'beside', 'next']);

/** True when a name is plain words: no role word, no number, no underscore. */
function isPlain(name: string): boolean {
  const n = name.trim();
  if (!n || n.length > 60) return false;
  if (!/^[A-Za-z][A-Za-z' -]*$/.test(n)) return false;
  return !ROLE_WORDS.has(n.toLowerCase());
}

/** Two to four plain words from a picture: its first thing, with the article and the trailing action cut off. */
function fromPicture(picture: string): string {
  let phrase = (picture.split(/[.;]/)[0] ?? '').trim().replace(/^(a|an|the)\s+/i, '');
  const first = phrase.split(/\s+/)[0] ?? '';
  if (GENERIC.test(first) && /\sof\s/i.test(phrase)) phrase = phrase.replace(/^[^]*?\sof\s+/i, '').replace(/^(a|an|the)\s+/i, '');
  const words: string[] = [];
  for (const w of phrase.split(/[\s,]+/)) {
    const bare = w.replace(/[^A-Za-z-]/g, '');
    if (!bare || STOP.has(bare.toLowerCase())) break;
    if (words.length >= 2 && /ing$/i.test(bare)) break;
    words.push(bare);
    if (words.length === 4) break;
  }
  const text = words.join(' ');
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : '';
}

/** A shot name the person can read: the model's own if it is plain, else words from the picture, else "Shot N". */
export function plainName(name: string, picture: string, index: number): string {
  if (isPlain(name)) return name.trim();
  return fromPicture(picture) || `Shot ${index}`;
}

const PAIRS: Array<[string, string]> = [
  ['harbor', 'harbour'], ['harbors', 'harbours'], ['gray', 'grey'], ['color', 'colour'], ['colors', 'colours'], ['flavor', 'flavour'],
  ['flavors', 'flavours'], ['favorite', 'favourite'], ['favorites', 'favourites'], ['center', 'centre'], ['centers', 'centres'],
  ['theater', 'theatre'], ['neighbor', 'neighbour'], ['neighbors', 'neighbours'], ['organize', 'organise'], ['realize', 'realise'],
  ['recognize', 'recognise'], ['analyze', 'analyse'], ['catalog', 'catalogue'], ['defense', 'defence'], ['jewelry', 'jewellery'],
  ['labor', 'labour'], ['honor', 'honour'], ['honors', 'honours'], ['behavior', 'behaviour'], ['traveled', 'travelled'], ['traveler', 'traveller'],
  ['yogurt', 'yoghurt'], ['donut', 'doughnut'], ['apologize', 'apologise'], ['customize', 'customise'], ['optimize', 'optimise'], ['minimize', 'minimise'],
];

export type Spelling = 'uk' | 'us';

/** Which spelling the person's words use. More of one wins; a tie or no words uses the app's language, else British. */
export function spellingFor(given: string, appLanguage?: string): Spelling {
  let us = 0;
  let uk = 0;
  for (const [a, b] of PAIRS) {
    us += new RegExp(`\\b${a}\\b`, 'gi').exec(given) ? 1 : 0;
    uk += new RegExp(`\\b${b}\\b`, 'gi').exec(given) ? 1 : 0;
  }
  if (us > uk) return 'us';
  if (uk > us) return 'uk';
  return appLanguage?.toLowerCase().startsWith('en-us') ? 'us' : 'uk';
}

function matchCase(from: string, to: string): string {
  if (from === from.toUpperCase() && from.length > 1) return to.toUpperCase();
  if (from.charAt(0) === from.charAt(0).toUpperCase()) return to.charAt(0).toUpperCase() + to.slice(1);
  return to;
}

/** The text with its spelling changed to the variant: British words for "uk", American for "us". Capitals are kept. */
export function localiseSpelling(text: string, variant: Spelling): string {
  let out = text;
  for (const [us, uk] of PAIRS) {
    const [from, to] = variant === 'uk' ? [us, uk] : [uk, us];
    out = out.replace(new RegExp(`\\b${from}\\b`, 'gi'), (m) => matchCase(m, to));
  }
  return out;
}

/** The American spellings still in a text, when the person's variant is British. Empty when the text already fits. */
export function wrongSpellings(text: string, variant: Spelling): string[] {
  return PAIRS.filter(([us, uk]) => new RegExp(`\\b${variant === 'uk' ? us : uk}\\b`, 'i').test(text)).map(([us, uk]) => (variant === 'uk' ? us : uk));
}
