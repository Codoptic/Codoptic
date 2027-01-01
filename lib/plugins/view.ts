import { CATEGORIES, type AppState, type AppTool, type Category, type CatalogueApp, type Permission, type ToolKind } from './types';

/** Lower case, no accents, and words split on anything that is not a letter or a digit. */
const words = (text: string) =>
  text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

/** Optimal string alignment distance: one insert, delete, change or swap of two neighbours is one edit. */
export function editDistance(a: string, b: string): number {
  let older: number[] = [];
  let previous: number[] = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row: number[] = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1;
      let best = Math.min((previous[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1, (previous[j - 1] ?? 0) + cost);
      if (i > 1 && j > 1 && a.charAt(i - 1) === b.charAt(j - 2) && a.charAt(i - 2) === b.charAt(j - 1)) best = Math.min(best, (older[j - 2] ?? 0) + 1);
      row.push(best);
    }
    older = previous;
    previous = row;
  }
  return previous[b.length] ?? 0;
}

/** A word of four letters or more may be one slip out; a longer one may be two. Shorter words must match in full. */
function tokenMatches(token: string, word: string): boolean {
  if (word.includes(token)) return true;
  if (token.length < 4) return false;
  const allowed = token.length >= 7 ? 2 : 1;
  return editDistance(token, word.slice(0, token.length)) <= allowed || editDistance(token, word) <= allowed;
}

export interface Searchable {
  id: string;
  name: string;
  purpose?: string;
  category?: string;
}

/** Every word of the query must match a word of the name, the purpose, the category or the id. A name match is listed first. */
export function searchApps<T extends Searchable>(apps: readonly T[], query: string): T[] {
  const tokens = words(query);
  if (tokens.length === 0) return [...apps];
  const scored: Array<{ app: T; score: number; index: number }> = [];
  apps.forEach((app, index) => {
    const nameWords = words(app.name);
    const other = words([app.id, app.purpose ?? '', app.category ?? ''].join(' '));
    const every = [...nameWords, ...other];
    if (!tokens.every((token) => every.some((word) => tokenMatches(token, word)))) return;
    const startsWithName = words(app.name).join(' ').startsWith(tokens.join(' '));
    const nameHit = tokens.every((token) => nameWords.some((word) => tokenMatches(token, word)));
    scored.push({ app, score: startsWithName ? 0 : nameHit ? 1 : 2, index });
  });
  return scored.sort((x, y) => x.score - y.score || x.index - y.index).map((entry) => entry.app);
}

/** The add list: popular apps first, then the rest by category in the catalogue's order. A popular app is listed once. */
export function groupForAdd(apps: readonly CatalogueApp[]): { popular: CatalogueApp[]; groups: Array<{ category: Category; apps: CatalogueApp[] }> } {
  const popular = apps.filter((app) => app.popular);
  const groups = CATEGORIES.map((category) => ({ category, apps: apps.filter((app) => !app.popular && app.category === category) })).filter((group) => group.apps.length > 0);
  return { popular, groups };
}

const TILE_TONES = ['bg-accent/20 text-accent', 'bg-accent-cool/20 text-accent-cool', 'bg-accent-warm/20 text-accent-warm', 'bg-warn/20 text-warn', 'bg-ink-700 text-ink-100'];

/** The first letters of the first two words, or the first two letters of one word. */
export function monogram(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  const [first = '', second = ''] = parts;
  const letters = parts.length >= 2 ? [...first].slice(0, 1).concat([...second].slice(0, 1)) : [...first].slice(0, 2);
  return letters.join('').toUpperCase();
}

/** A colour from the id, so an app keeps its colour on every visit. */
export function tileTone(id: string): string {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return TILE_TONES[hash % TILE_TONES.length] ?? 'text-ink-100';
}

export const STATE_WORDS: Record<AppState, string> = { connecting: 'Signing in', on: 'On', expired: 'Sign in again', failed: 'Not answering', off: 'Off' };

export const STATE_TONES: Record<AppState, string> = { connecting: 'text-accent', on: 'text-accent-cool', expired: 'text-warn', failed: 'text-danger', off: 'text-ink-400' };

/** A short mark for an app that needs something before it can connect. Null when it connects with one press. */
export function needMark(app: CatalogueApp): string | null {
  if (app.yourAddress) return 'Needs your address';
  if (app.asks?.length) return 'Needs a folder';
  if (app.signIn === 'key') return 'Needs a key';
  if (app.signIn === 'own_client') return 'Needs set-up';
  if (app.signIn === 'mac') return 'Uses this Mac';
  return null;
}

export const PERMISSION_WORDS: Record<Permission, string> = { allow: 'Allow', ask: 'Ask', block: 'Block' };

/** Allow, Ask and Block; a tool that always asks cannot be allowed. */
export function choicesFor(tool: AppTool): Permission[] {
  return tool.alwaysAsks ? ['ask', 'block'] : ['allow', 'ask', 'block'];
}

const GROUP_LABELS: Record<ToolKind, string> = { read: 'Reads', write: 'Changes', delete: 'Deletes' };

/** Tools in the order Reads, Changes, Deletes. A group with no tools is left out. */
export function toolGroups(tools: readonly AppTool[]): Array<{ kind: ToolKind; label: string; tools: AppTool[] }> {
  return (['read', 'write', 'delete'] as const)
    .map((kind) => ({ kind, label: GROUP_LABELS[kind], tools: tools.filter((tool) => tool.kind === kind) }))
    .filter((group) => group.tools.length > 0);
}

/** The shortest of an app's example asks: the line that says what to try once it is on. */
export function firstTry(app: Pick<CatalogueApp, 'tries'>): string | null {
  return [...app.tries].sort((a, b) => a.length - b.length)[0] ?? null;
}

/** An app that is not answering, or needs a sign-in again, comes first. The other apps keep their order. */
export function needsFirst<T extends { state: AppState }>(apps: readonly T[]): T[] {
  const needs = (app: T) => (app.state === 'failed' || app.state === 'expired' ? 0 : 1);
  return apps.map((app, index) => ({ app, index })).sort((x, y) => needs(x.app) - needs(y.app) || x.index - y.index).map((entry) => entry.app);
}

/** A tool's name as words, for a person to read: run_sql becomes "run sql". The exact name stays in the tooltip. */
export function toolWords(name: string): string {
  return name.replace(/[_-]+/g, ' ').trim();
}

/** The app named by a link such as /plugins?app=sentry, or null when the link names none. */
export function linkedApp(search: string): string | null {
  const id = new URLSearchParams(search).get('app')?.trim();
  return id ? id : null;
}
