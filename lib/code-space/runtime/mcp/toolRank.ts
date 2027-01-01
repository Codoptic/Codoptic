/**
 * Finds the MCP tools a plain request means. Each word of the request counts where it appears: in the tool's name, in the app's
 * name, in the app's purpose from the catalogue, or in the tool's description. Plurals match their singular ("queries" is "query").
 * Round six W6.4 (audit A3 F5): a tool's own name counts most, an action word such as "create" counts little, and the app's name and
 * purpose count once per word, so they do not pull in every tool of an app. Everyday words for a need (calendar, drive, email) also
 * count, a little less, as the words an app or tool would use.
 */
export interface RankableTool {
  name: string;
  description: string;
}

/** The app a tool belongs to, read from its name: mcp__<server>__<tool>. */
export function serverOfTool(name: string): string {
  return name.match(/^mcp__([^_]+)__/)?.[1] ?? '';
}

/** The catalogue's apps by id, for the words that describe them. */
export function catalogueWords(apps: ReadonlyArray<{ id: string; name: string; purpose: string }>): Map<string, AppWords> {
  return new Map(apps.map((app) => [app.id, { name: app.name, purpose: app.purpose }] as const));
}

export interface AppWords {
  name: string;
  purpose: string;
}

const STOP_WORDS = new Set([
  'a', 'an', 'and', 'any', 'all', 'at', 'by', 'can', 'do', 'does', 'for', 'from', 'how', 'in', 'is', 'it', 'me', 'my', 'of', 'on', 'or',
  'please', 'show', 'the', 'this', 'to', 'what', 'which', 'with', 'i', 'are', 'that', 'find', 'get', 'give', 'list', 'tell',
]);

export function stem(word: string): string {
  if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}

/** The distinct, stemmed words of a text, without filler words. */
export function requestWords(text: string): string[] {
  const words = text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 1 && !STOP_WORDS.has(word))
    .map(stem);
  return [...new Set(words)];
}

/** Action words that many tools share ("create_issue", "create_event"): they count little, so they do not pick a tool by themselves. */
const GENERIC_ACTIONS = new Set(['create', 'get', 'list', 'search', 'send', 'update', 'delete', 'read', 'find', 'make', 'add', 'run', 'set']);

/** Everyday words for a need, and the words a tool or an app for it would use. They count less than the person's own words. */
const NEED_SYNONYMS: Record<string, string[]> = {
  calendar: ['event', 'schedule', 'meeting', 'calendly', 'booking'],
  rain: ['weather', 'forecast'],
  temperature: ['weather', 'forecast'],
  schedule: ['calendar', 'event', 'meeting'],
  meeting: ['calendar', 'event', 'schedule'],
  drive: ['file', 'document', 'storage'],
  file: ['document', 'storage', 'drive'],
  document: ['doc', 'file'],
  doc: ['document', 'file'],
  email: ['mail', 'message', 'inbox'],
  mail: ['email', 'inbox'],
  inbox: ['email', 'mail'],
  spreadsheet: ['sheet', 'excel'],
  excel: ['spreadsheet', 'sheet'],
  sheet: ['spreadsheet', 'excel'],
  teams: ['chat', 'message'],
};

/** The words a request needs, and the words that mean the same kind of thing (stemmed like the request's own). Primary words come first. */
export function needWords(query: string): { primary: string[]; related: string[] } {
  const primary = requestWords(query);
  const primarySet = new Set(primary);
  const related = [...new Set(primary.flatMap((word) => (NEED_SYNONYMS[word] ?? []).map(stem)))].filter((word) => !primarySet.has(word));
  return { primary, related };
}

/**
 * The tools that match the request, best first. An empty request keeps every tool in its own order. A request with words that
 * match nothing returns no tool. A word in the tool's name counts most (an action word less), then its app, its app's purpose, its description.
 */
export function rankMcpTools<T extends RankableTool>(tools: readonly T[], query: string, apps: ReadonlyMap<string, AppWords>): T[] {
  const { primary: words, related } = needWords(query);
  if (!words.length) return query.trim() ? [] : [...tools];
  const scored = tools.map((tool, index) => {
    const server = serverOfTool(tool.name);
    const app = apps.get(server);
    const nameWords = new Set(requestWords(tool.name.replace(/^mcp__[^_]+__/, '').replace(/_/g, ' ')));
    const appWords = new Set(requestWords(`${server} ${app?.name ?? ''}`));
    const purposeWords = new Set(requestWords(app?.purpose ?? ''));
    const descriptionWords = new Set(requestWords(tool.description));
    let score = 0;
    for (const word of words) {
      if (nameWords.has(word)) score += GENERIC_ACTIONS.has(word) ? 1 : 3;
      if (appWords.has(word)) score += 1;
      if (purposeWords.has(word)) score += 1;
      if (descriptionWords.has(word)) score += 1;
    }
    for (const word of related) {
      if (nameWords.has(word)) score += 2;
      if (appWords.has(word) || purposeWords.has(word)) score += 1;
      if (descriptionWords.has(word)) score += 1;
    }
    return { tool, index, score };
  });
  return scored
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((item) => item.tool);
}

/** The products behind Codoptic's own servers, as people write them. Only names that are not also ordinary words of code: "sheet", "docs" and "calendar" are. */
const BUILT_IN_NAMES: Record<string, RegExp> = {
  'codoptic-google': /\b(?:[Gg]oogle|GOOGLE|[Gg][Mm]ail)\b|(?<=\S\s+)\bDrive\b/,
  'codoptic-microsoft': /\b(?:microsoft|outlook|onedrive|sharepoint)\b/i,
};

/** Whether the request names the app itself. A name is matched as it is written ("Stripe"), so "add a stripe to the rows" names nothing. */
function namesApp(request: string, server: string, app: AppWords | undefined): boolean {
  const builtIn = BUILT_IN_NAMES[server];
  if (builtIn) return builtIn.test(request);
  if (!app?.name) return false;
  return new RegExp(`(?<![A-Za-z0-9])${app.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9])`).test(request);
}

/**
 * The tools of an app the request names, best first. A word the tool and the request share is not enough: "write the docs for the API",
 * "fix the sheet component" and "style sheets are not loaded" offered Google's tools, 10 of 15 ordinary coding requests (2 January 2027).
 * What is not named is still found with tool_search.
 */
export function namedByRequest<T extends RankableTool>(tools: readonly T[], query: string, apps: ReadonlyMap<string, AppWords>): T[] {
  const { primary } = needWords(query);
  const ofNamedApps = tools.filter((tool) => namesApp(query, serverOfTool(tool.name), apps.get(serverOfTool(tool.name))));
  if (!ofNamedApps.length) return [];
  // An action word alone does not pick one of the app's tools: asked to delete a Drive file, the tool that deletes a calendar event is no help.
  return rankMcpTools(ofNamedApps, query, apps).filter((tool) => {
    const server = serverOfTool(tool.name);
    const app = apps.get(server);
    const words = new Set([...requestWords(tool.name.replace(/^mcp__[^_]+__/, '').replace(/_/g, ' ')), ...requestWords(`${server} ${app?.name ?? ''}`)]);
    return primary.some((word) => words.has(word) && !GENERIC_ACTIONS.has(word));
  });
}
