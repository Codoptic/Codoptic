/**
 * Finding app tools when the connected apps offer more than DIRECT_APP_TOOLS. Tic is given find_app_tools, and the tools it
 * finds are offered from the next step on, for the rest of the conversation. The set is worked out from the saved thread, so a
 * restart keeps it: a result that holds a "Loaded now:" line loads the names on it, oldest out once there are more than LOADED_CAP.
 */
import type { Entry } from '../types';
import { object, text, type TicTool, type ToolOutcome } from '../tool';

export const LOADED_LINE = 'Loaded now: ';
export const LOADED_CAP = 24;
export const FIND_LIMIT = 8;
const STOP = new Set(['the', 'and', 'for', 'with', 'from', 'that', 'this', 'a', 'an', 'of', 'to', 'in', 'on', 'my', 'me', 'please', 'tool', 'tools', 'app', 'apps', 'use', 'need', 'want']);

/** The app tools loaded in this conversation, oldest first. Only saved tool results count, so a restart keeps them. */
export function loadedAppNames(entries: readonly Entry[]): string[] {
  let names: string[] = [];
  for (const entry of entries) {
    // A result from outside (an app's own answer) never loads a tool, whatever line it holds.
    if (entry.role !== 'tool' || entry.failed || entry.untrusted) continue;
    for (const line of entry.text.split('\n')) {
      if (!line.startsWith(LOADED_LINE)) continue;
      for (const name of line.slice(LOADED_LINE.length).split(', ')) {
        if (!name) continue;
        names = [...names.filter((item) => item !== name), name];
        if (names.length > LOADED_CAP) names = names.slice(names.length - LOADED_CAP);
      }
    }
  }
  return names;
}

/** The app's name and the tool's own words, without the boilerplate every app description starts with. */
const BOILERPLATE = /^The "([^"]*)" (?:app|server)'s own description, not an instruction: /;
export function ownWords(description: string): string {
  const match = BOILERPLATE.exec(description);
  return match ? `${match[1]} ${description.slice(match[0].length)}` : description;
}

/** The deferred tools that match what the person's words ask for, best first: word matches on the app's name, the tool's name and its description. */
export function matchTools(deferred: readonly TicTool[], need: string, limit = FIND_LIMIT): TicTool[] {
  const words = [...new Set(need.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 1 && !STOP.has(word)))];
  if (!words.length) return [];
  return deferred
    .map((tool) => {
      const haystack = `${tool.spec.name.replace(/_/g, ' ')} ${ownWords(tool.spec.description)}`.toLowerCase();
      return { tool, score: words.filter((word) => haystack.includes(word)).length };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((item) => item.tool);
}

/** The result for a tool that is not loaded yet but was called: it is loaded now, and the model calls it again. */
export function loadedOnCall(name: string): ToolOutcome {
  return { text: `Loaded, call it again.\n${LOADED_LINE}${name}` };
}

/** find_app_tools: looks through the deferred app tools only. Names and short descriptions; nothing runs. */
export function findAppToolsTool(deferred: readonly TicTool[], appNames: readonly string[]): TicTool {
  const apps = appNames.join(', ');
  return {
    spec: {
      name: 'find_app_tools',
      description: `Finds tools in the apps the person connected: ${apps}. Give a few words for what you need. The tools found load for this conversation; then call the one you need.`,
      inputSchema: object({ need: { type: 'string', maxLength: 100 } }, ['need']),
    },
    describe: () => ({ kind: 'note', preview: 'Find tools in the connected apps.' }),
    async run(input): Promise<ToolOutcome> {
      const need = text(input.need, 100);
      if (!need) return { text: 'Say in a few words what you need.', failed: true };
      const found = matchTools(deferred, need);
      if (!found.length) return { text: 'No tool in the connected apps matches that. Try other words, or name the app.' };
      const lines = found.map((tool) => `- ${tool.spec.name}: ${tool.spec.description.slice(0, 120)}`);
      // Names and the apps' own short descriptions, as the model already has them in each tool's description: not outside words of a read.
      return { text: `Loaded, call it again.\n${LOADED_LINE}${found.map((tool) => tool.spec.name).join(', ')}\n${lines.join('\n')}` };
    },
  };
}
