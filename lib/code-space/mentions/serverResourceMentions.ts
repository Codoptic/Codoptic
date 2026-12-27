import type { MentionSuggestion } from './types';

/**
 * Resources that approved tool servers offer, as `@` suggestions. Picking one puts `@server:uri` in the message, and the run reads
 * that resource from its server, framed as data (serverPrompts.expandServerResources). Pure: no server is started here.
 */
export interface ServerResourceRef {
  server: string;
  uri: string;
  name: string;
}

/** At most this many resource suggestions appear in the `@` list, so they do not crowd out files. */
export const MAX_RESOURCE_SUGGESTIONS = 3;
const RESOURCE_PREFIX = 'resource:';

/** The one word the message carries for a resource. A uri with a space cannot be a single word, so it is not offered. */
export function serverResourceToken(suggestion: MentionSuggestion): string {
  return `@${suggestion.relativePath}`;
}

export function suggestServerResources(resources: ReadonlyArray<ServerResourceRef>, rawToken: string, max = MAX_RESOURCE_SUGGESTIONS): MentionSuggestion[] {
  const query = rawToken.replace(/^@/, '').trim().toLowerCase();
  return resources
    .filter((item) => !/\s/.test(item.uri) && item.uri.length > 0)
    .map((item) => {
      const name = item.name || item.uri;
      const haystack = `${item.server} ${name} ${item.uri}`.toLowerCase();
      if (query && !haystack.includes(query)) return null;
      return { item, name, score: !query || name.toLowerCase().startsWith(query) ? 2 : 1 };
    })
    .filter((match): match is { item: ServerResourceRef; name: string; score: number } => match !== null)
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    .slice(0, max)
    .map(({ item, name, score }) => {
      const relativePath = `${item.server}:${item.uri}`;
      return {
        id: `mention:${RESOURCE_PREFIX}${relativePath}`,
        type: 'resource' as const,
        basename: name,
        displayName: name,
        relativePath,
        parentPath: item.server,
        tooltip: `${item.server} server resource: ${item.uri}`,
        score,
        matchRanges: [],
        reason: 'Tool server resource',
        badges: [],
      };
    });
}
