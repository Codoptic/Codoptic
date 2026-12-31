/**
 * Finds the MCP tools a plain request means. Each word of the request counts where it appears: in the tool's name, in the app's
 * name, in the app's purpose from the catalogue, or in the tool's description. Plurals match their singular ("queries" is "query").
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

function stem(word: string): string {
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

/**
 * The tools that match the request, best first. An empty request keeps every tool in its own order. A request with words that
 * match nothing returns no tool. A word that matches the tool's name counts most, then its app, its app's purpose, its description.
 */
export function rankMcpTools<T extends RankableTool>(tools: readonly T[], query: string, apps: ReadonlyMap<string, AppWords>): T[] {
  const words = requestWords(query);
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
      if (nameWords.has(word)) score += 3;
      if (appWords.has(word)) score += 3;
      if (purposeWords.has(word)) score += 2;
      if (descriptionWords.has(word)) score += 1;
    }
    return { tool, index, score };
  });
  return scored
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((item) => item.tool);
}
