import { CATALOGUE } from '@/lib/plugins/catalogue';
import type { CatalogueApp } from '@/lib/plugins/types';
import type { CodeAgentContext, ToolExecutionResult } from '../tools/context';
import { needWords, requestWords } from './toolRank';

/** At most this many apps are offered for one need. */
export const SUGGEST_LIMIT = 3;

/**
 * The catalogue apps that match a need and that the person has not connected. The words count in the app's name, its id, its
 * category and its purpose; a word the person used counts twice, and a word that means the same kind of thing (calendar, meeting)
 * counts once (round six W6.4, audit A3 F5). An app with no word in common is not offered.
 */
export function matchUnconnectedApps(need: string, connectedIds: ReadonlySet<string>, catalogue: readonly CatalogueApp[] = CATALOGUE): CatalogueApp[] {
  const { primary, related } = needWords(need);
  if (!primary.length) return [];
  return catalogue
    .filter((app) => !connectedIds.has(app.id))
    .map((app, index) => {
      const haystack = new Set(requestWords(`${app.id} ${app.name} ${app.category} ${app.purpose}`));
      const score = 2 * primary.filter((word) => haystack.has(word)).length + related.filter((word) => haystack.has(word)).length;
      return { app, index, score };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, SUGGEST_LIMIT)
    .map((item) => item.app);
}

/** What the run is told about the suggestion. Nothing is connected here: the person does that on the Plugins page. */
export function suggestAppAnswer(apps: readonly CatalogueApp[]): ToolExecutionResult {
  if (!apps.length) {
    return { content: 'No app in the catalogue matches that. Go on without one, or say what the person would need to connect.' };
  }
  const lines = apps.map((app) => `- ${app.name}: ${app.purpose} Connect it at /plugins?app=${app.id}.`);
  return {
    content: [
      'Not connected yet. The person connects an app on the Plugins page, and nothing connects by itself.',
      ...lines,
      'The run goes on without it, and you will be told when it is connected.',
    ].join('\n'),
  };
}

/** The suggest_app tool: a card for each match, and the reply above. Used only for a need in the person's own request. */
export async function suggestApp(ctx: CodeAgentContext, need: string): Promise<ToolExecutionResult> {
  const known = new Set<string>(ctx.appRun?.appIds() ?? []);
  const apps = matchUnconnectedApps(need, known);
  for (const app of apps) {
    ctx.emit({
      type: 'agent_status',
      status: {
        id: `status:${ctx.runId}:app-suggest:${app.id}`,
        title: `Connect ${app.name}`,
        detail: app.purpose,
        status: 'pending',
        createdAt: Date.now(),
        action: { label: 'Connect', href: `/plugins?app=${encodeURIComponent(app.id)}` },
      },
    });
  }
  ctx.appRun?.noteSuggested(apps.map((app) => app.id));
  return suggestAppAnswer(apps);
}
