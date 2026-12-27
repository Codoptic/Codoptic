import { addFact, type Scan } from '../scan';
import { scanRules, type Rule } from './scanText';

/** Folders of the operating system, which code names as often as it names pages. */
const SYSTEM_FOLDER = /^\/(?:Applications|Library|System|bin|dev|etc|opt|private|proc|sbin|tmp|usr|var)(?:\/|$)/;
/** A quoted "/…" is a page or an address only when it has a word in it: not a switch (`/d`), a glob, or a piece of an encoded picture. */
const looksLikeRoute = (value: string): boolean => !value.includes('//') && !/%3[ce]/i.test(value) && /[A-Za-z]{2}/.test(value) && !SYSTEM_FOLDER.test(value);

const ROUTE_KIND = (value: string): string => (/\/api\/|\/v\d+\//.test(value) ? 'endpoint' : 'route');

/** Behaviour a shipped script or page reveals: routes, addresses, storage keys, flags and event names. */
export const BEHAVIOUR_RULES: Rule[] = [
  { kind: ROUTE_KIND, re: /["'`](\/[A-Za-z0-9_\-.~:/{}*+%?=&]{1,120})["'`]/g, pick: (m) => (looksLikeRoute(String(m[1])) ? m[1] : undefined), max: 400 },
  { kind: 'address', re: /["'`]((?:https?|wss?):\/\/[^"'`\s]{3,200})["'`]/g, pick: (m) => m[1], max: 200 },
  { kind: 'storage', re: /\b(localStorage|sessionStorage)\.(?:getItem|setItem|removeItem)\(\s*["'`]([^"'`]{1,80})["'`]/g, pick: (m) => `${m[1]}:${m[2]}`, max: 200 },
  { kind: 'flag', re: /\b(?:isEnabled|isFeatureEnabled|featureEnabled|hasFeature|getFlag|useFlag|feature|flag|experiment)\(\s*["'`]([\w.:-]{2,80})["'`]/g, pick: (m) => m[1], max: 200 },
  { kind: 'event', re: /\b(?:addEventListener|removeEventListener|dispatchEvent|emit|once|subscribe|publish|trigger)\(\s*["'`]([\w:.-]{2,80})["'`]/g, pick: (m) => m[1], max: 200 },
];

/** How a bundle was split into modules, where the bundler left a mark. */
const MODULE_RULES: Rule[] = [
  { kind: 'module', re: /\/\*\*\*\/ "(\.\/[^"]+)":/g, pick: (m) => m[1], max: 2000, inComments: true },
  { kind: 'module', re: /^\/\/ ([^\n]{1,200}\.[cm]?[jt]sx?)$/gm, pick: (m) => m[1], max: 2000, inComments: true },
];

/** Package banners and licence lines, which name a dependency and its version. */
const BANNER_RULES: Rule[] = [
  { kind: 'version', re: /\/\*!?\s*([A-Za-z@][\w@/.-]*)\s+v?(\d+\.\d+\.\d+[\w.-]*)/g, pick: (m) => `${m[1]}@${m[2]}`, max: 200, inComments: true },
  { kind: 'version', re: /@version\s+(\S{1,40})/g, pick: (m) => m[1], max: 50, inComments: true },
  { kind: 'licence', re: /@license\s+([^\n*]{2,120})/g, pick: (m) => String(m[1]).trim(), max: 50, inComments: true },
];

/** String literals that read as words, not paths or addresses (those have their own rules). */
const WORD_STRING: Rule = {
  kind: 'string',
  re: /(["'`])([^"'`\n\\]{6,120})\1/g,
  pick: (m) => (/[A-Za-z]{3}/.test(String(m[2])) && !/^[/.]|:\/\//.test(String(m[2])) ? m[2] : undefined),
  max: 300,
};

/**
 * A JavaScript file or inline script. `sibling` returns the text of a file named by a source map reference,
 * or null when the target does not hold it.
 */
export function readJs(scan: Scan, file: string, text: string, sibling: (url: string) => string | null): void {
  scanRules(scan, file, text, [...MODULE_RULES, ...BANNER_RULES, ...BEHAVIOUR_RULES, WORD_STRING], 'js: module, banner, behaviour and string scan');
  readSourceMap(scan, file, text, sibling);
}

/** Source map: the list of original source files, read from an inline data URL or a sibling file. */
export function readSourceMap(scan: Scan, file: string, text: string, sibling: (url: string) => string | null): void {
  const m = /\/\/# sourceMappingURL=(\S+)/.exec(text.slice(-4096)) ?? null;
  if (!m) return;
  const url = m[1] ?? '';
  let mapText: string | null = null;
  let where = `${file}:sourceMappingURL`;
  const inline = /^data:application\/json;(?:charset=[^;]+;)?base64,(.+)$/.exec(url);
  if (inline) {
    mapText = Buffer.from(inline[1] ?? '', 'base64').toString('utf8');
    where = `${file}:inline source map`;
  } else {
    mapText = sibling(url);
  }
  if (mapText === null) {
    addFact(scan, { kind: 'sourcemap', where, text: `sourceMappingURL=${url} (the map is not in this target)`, how: 'js: source map reference', key: url, value: url });
    return;
  }
  let map: { sources?: unknown };
  try {
    map = JSON.parse(mapText);
  } catch {
    addFact(scan, { kind: 'sourcemap', where, text: `sourceMappingURL=${url} (the map is not valid JSON)`, how: 'js: source map reference', key: url, value: url });
    return;
  }
  const sources = Array.isArray(map.sources) ? map.sources.filter((s): s is string => typeof s === 'string') : [];
  addFact(scan, { kind: 'sourcemap', where, text: `source map lists ${sources.length} source files`, how: 'js: source map', key: url, value: String(sources.length) });
  for (const source of sources.slice(0, 2000)) {
    addFact(scan, { kind: 'sourcemap_source', where, text: source, how: 'js: source map sources', key: source, value: source });
  }
}
