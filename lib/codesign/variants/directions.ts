/**
 * The versions a person asks for: how many, and the direction each one takes. The directions are short names shown as the
 * versions' titles; the person may rename them. Each direction becomes one line of words the design model is asked to follow.
 *
 * No direction may go against the request. A request that asks for calm or quiet never gets a loud direction; one that says
 * to keep a colour, the type or the layout never gets a direction that changes it. Each name is checked against what the
 * request holds, with plain word lists, so the check is the same every time and needs no model.
 */

export const DEFAULT_VERSIONS = 3;
export const MIN_VERSIONS = 2;
export const MAX_VERSIONS = 6;

/** Fixed starting directions, in the order they are offered. Each is a different way to make the same request. */
export const DIRECTIONS = ['Calm and wide', 'Bold type', 'Picture first', 'Quiet grid', 'High contrast', 'Soft and rounded'] as const;
/** Spare names for when the request rules out some of the fixed ones. None of them changes a colour, the type or the layout. */
const SPARE = ['Airy', 'Simple', 'Classic'] as const;

export type VersionCount = { ok: true; count: number } | { ok: false; message: string };

/** A count from the person: a whole number from 2 to 6. Anything else is refused in words, and nothing starts. */
export function parseCount(value: unknown = DEFAULT_VERSIONS): VersionCount {
  if (typeof value !== 'number' || !Number.isInteger(value)) return { ok: false, message: `Choose ${MIN_VERSIONS} to ${MAX_VERSIONS} versions.` };
  if (value < MIN_VERSIONS || value > MAX_VERSIONS) return { ok: false, message: `Choose ${MIN_VERSIONS} to ${MAX_VERSIONS} versions.` };
  return { ok: true, count: value };
}

/** What a request holds back: a colour, the type or the layout it says to keep, and whether it asks for calm. */
export interface Locks {
  colour: boolean;
  type: boolean;
  layout: boolean;
  calm: boolean;
}

const KEEP = /\b(keep|keeps|keeping|same|unchanged|don'?t change|do not change|stay|stays|as it is|as they are)\b/i;
const COLOUR_WORDS = /\b(colou?rs?|palette|brand|blue|red|green|yellow|orange|purple|pink|teal|navy|gold|black|white|grey|gray|brown|cream|mint|tone|tones|hue)\b/i;
const TYPE_WORDS = /\b(fonts?|typefaces?|type|typography|lettering)\b/i;
const LAYOUT_WORDS = /\b(layout|grid|structure|columns?|spacing)\b/i;
const CALM_WORDS = /\b(calm|quiet|gentle|soft|subtle|minimal|minimalist|simple|restrained|understated|peaceful)\b/i;

/** The locks a request sets. A word alone is not enough: a colour is held only when the request also says to keep it. */
export function locksOf(request: string): Locks {
  const keep = KEEP.test(request);
  return {
    colour: keep && COLOUR_WORDS.test(request),
    type: keep && TYPE_WORDS.test(request),
    layout: keep && LAYOUT_WORDS.test(request),
    calm: CALM_WORDS.test(request),
  };
}

/** What a direction name changes. Used to check it against the request's locks. */
export function changesOf(name: string): { colour: boolean; type: boolean; layout: boolean; loud: boolean } {
  return {
    colour: /contrast|colou?r|blue|red|green|yellow|orange|purple|pink|teal|navy|gold|black|white|grey|gray|brown|cream|mint|palette|hue|neon|vivid|bright|pastel|ocean|forest|sunset|autumn|ember|earth|dark|light|monochrome|brand/i.test(name),
    type: /\btype\b|font|typeface|serif|typography|lettering/i.test(name),
    layout: /grid|wide|layout|column|stack|centre|center|spacious/i.test(name),
    loud: /contrast|bold|loud|neon|vivid|bright|punchy|striking|dramatic|maximal|bold/i.test(name),
  };
}

/** Whether a name goes against the request. A name that does is never used, even when the person typed it. */
export function fits(name: string, request: string): boolean {
  const locks = locksOf(request);
  const change = changesOf(name);
  if (locks.colour && change.colour) return false;
  if (locks.type && change.type) return false;
  if (locks.layout && change.layout) return false;
  if (locks.calm && change.loud) return false;
  return true;
}

/** Why a name goes against the request, in words for the person. Null when it fits. */
export function conflictWords(name: string, request: string): string | null {
  if (fits(name, request)) return null;
  const locks = locksOf(request);
  const change = changesOf(name);
  const held = locks.colour && change.colour ? 'the colours' : locks.type && change.type ? 'the type' : locks.layout && change.layout ? 'the layout' : 'calm';
  return `"${name}" changes ${held === 'calm' ? 'a calm request into a loud one' : held}, which the request asks to keep. Pick another direction.`;
}

function clean(name: string): string {
  return name.replace(/[\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);
}

/**
 * The names for `count` versions. A name the person gave is used as it is, cut to 40 characters, unless it goes against the
 * request (then the fixed list is used for that version). Two versions cannot share a title: a repeat gets a number.
 */
export function directionNames(count: number, given: readonly string[] = [], request = ''): string[] {
  const cleaned = given.map(clean).filter(Boolean);
  const pool = [...DIRECTIONS, ...SPARE].filter((name) => fits(name, request));
  const names: string[] = [];
  let spare = 0;
  for (let i = 0; i < count; i += 1) {
    const wanted = cleaned[i];
    let base = wanted && fits(wanted, request) ? wanted : undefined;
    if (!base) {
      // The next fixed name that the request allows and that is not already used in this set.
      while (spare < pool.length && names.some((n) => n === pool[spare] || n.replace(/ \(\d+\)$/, '') === pool[spare])) spare += 1;
      base = pool[spare] ?? `Direction ${i + 1}`;
      spare += 1;
    }
    const repeats = names.filter((n) => n === base || n.replace(/ \(\d+\)$/, '') === base).length;
    names.push(repeats === 0 ? base : `${base} (${repeats + 1})`);
  }
  return names;
}

/** The line of words the design model follows for one version. */
export function directionPrompt(name: string, request: string): string {
  return `Make this design in the "${name}" direction. Keep the same words and facts as the request; change the look, layout and emphasis to follow this direction.\n\nRequest: ${request}`;
}

/** The words that ask the model for names. It gets the request and the count, and nothing else. */
export function namesPrompt(request: string, count: number): string {
  return `Name ${count} different design directions for this request. Each is two or three words, a title only. Do not go against the request: if it asks for calm, do not name anything loud; if it asks to keep a colour, the type or the layout, do not name a change to it. Reply with the names only, one per line.\n\nRequest: ${request}`;
}

/** Reads the model's reply into names: one per line, numbering and quotes removed. */
export function parseNames(reply: string, count: number): string[] {
  const out: string[] = [];
  for (const line of reply.split(/\r?\n/)) {
    const name = clean(line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').replace(/^["'“”]+|["'“”]+$/g, '').replace(/[.:]+$/, ''));
    if (!name || name.split(' ').length > 4 || out.includes(name)) continue;
    out.push(name);
    if (out.length === count) break;
  }
  return out;
}

export interface DirectionPlan {
  names: string[];
  /** `model`: the names came from the model and all fit. `fixed`: the fixed list was used, in whole or in part. */
  source: 'model' | 'fixed';
}

/**
 * The names shown before a start. The model names them from the request; when it fails, or answers late, or a name goes against
 * the request, the fixed list is used for that slot. Nothing here waits longer than the caller's `timeoutMs`.
 */
export async function planDirections(
  request: string,
  count: number,
  ask: ((prompt: string, signal: AbortSignal) => Promise<string>) | null,
  timeoutMs = 10_000,
): Promise<DirectionPlan> {
  const fixed = directionNames(count, [], request);
  if (!ask) return { names: fixed, source: 'fixed' };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const reply = await Promise.race([
      ask(namesPrompt(request, count), controller.signal),
      new Promise<never>((_, reject) => controller.signal.addEventListener('abort', () => reject(new Error('slow')), { once: true })),
    ]);
    const proposed = parseNames(reply, count);
    const safe = proposed.filter((name) => fits(name, request));
    if (safe.length < count) return { names: directionNames(count, safe, request), source: 'fixed' };
    return { names: directionNames(count, safe, request), source: 'model' };
  } catch {
    return { names: fixed, source: 'fixed' };
  } finally {
    clearTimeout(timer);
  }
}
