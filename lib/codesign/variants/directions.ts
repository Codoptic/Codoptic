/**
 * The versions a person asks for: how many, and the direction each one takes. The directions are short names shown as the
 * versions' titles; the person may rename them. Each direction becomes one line of words the design model is asked to follow.
 */

export const DEFAULT_VERSIONS = 3;
export const MIN_VERSIONS = 2;
export const MAX_VERSIONS = 6;

/** Fixed starting directions, in the order they are offered. Each is a different way to make the same request. */
export const DIRECTIONS = ['Calm and wide', 'Bold type', 'Picture first', 'Quiet grid', 'High contrast', 'Soft and rounded'] as const;

export type VersionCount = { ok: true; count: number } | { ok: false; message: string };

/** A count from the person: a whole number from 2 to 6. Anything else is refused in words, and nothing starts. */
export function parseCount(value: unknown = DEFAULT_VERSIONS): VersionCount {
  if (typeof value !== 'number' || !Number.isInteger(value)) return { ok: false, message: `Choose ${MIN_VERSIONS} to ${MAX_VERSIONS} versions.` };
  if (value < MIN_VERSIONS || value > MAX_VERSIONS) return { ok: false, message: `Choose ${MIN_VERSIONS} to ${MAX_VERSIONS} versions.` };
  return { ok: true, count: value };
}

/** The names for `count` versions. A name the person gave is used as it is, cut to 40 characters; the rest come from the list. */
export function directionNames(count: number, given: readonly string[] = []): string[] {
  const cleaned = given.map((g) => g.replace(/[\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40)).filter(Boolean);
  const names: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const base = cleaned[i] ?? DIRECTIONS[i % DIRECTIONS.length]!;
    // Two versions cannot share a title: a repeat gets a number.
    const repeats = names.filter((n) => n === base || n.replace(/ \(\d+\)$/, '') === base).length;
    names.push(repeats === 0 ? base : `${base} (${repeats + 1})`);
  }
  return names;
}

/** The line of words the design model follows for one version. */
export function directionPrompt(name: string, request: string): string {
  return `Make this design in the "${name}" direction. Keep the same words and facts as the request; change the look, layout and emphasis to follow this direction.\n\nRequest: ${request}`;
}
