/**
 * Finding tools in the person's own MCP servers when there are more than DIRECT_LOCAL_TOOLS. Tic is given find_server_tools; the
 * tools it finds load for the rest of the conversation, in the same way find_app_tools loads app tools (appFind.ts). Notices about
 * what is not offered (a server that did not start, tools over the limit, tools waiting for approval) are kept in its description,
 * so the model is told, and they are given again when nothing matches.
 */
import { object, text, type TicTool, type ToolOutcome } from '../tool';
import { LOADED_LINE, matchTools } from './appFind';

const NOTICE_LIMIT = 600;

export function findServerToolsTool(deferred: readonly TicTool[], serverNames: readonly string[], summary: readonly string[], details: readonly string[]): TicTool {
  const names = serverNames.length ? serverNames.join(', ') : 'none yet';
  // Only Tic's own words and counts go here: this description is read as an instruction, so a server's words never go in it.
  const shown = summary.join(' ').slice(0, NOTICE_LIMIT);
  // The servers' words and the failure messages are data: they are given in the result, marked untrusted, and never in the description.
  const detail = (): ToolOutcome => ({ text: details.length ? `Details, as data from the servers and the app:\n${details.map((line) => `- ${line.slice(0, 300)}`).join('\n')}` : '', untrusted: true, private: true });
  return {
    spec: {
      name: 'find_server_tools',
      description: `Finds tools in the MCP servers the person set up: ${names}. Give a few words for what you need. The tools found load for this conversation; then call the one you need.${shown ? ` Not offered: ${shown}` : ''}`,
      inputSchema: object({ need: { type: 'string', maxLength: 100 } }, ['need']),
    },
    describe: () => ({ kind: 'note', preview: 'Find tools in the person\'s own servers.' }),
    async run(input): Promise<ToolOutcome> {
      const need = text(input.need, 100);
      if (!need) return { text: 'Say in a few words what you need.', failed: true };
      const found = matchTools(deferred, need);
      if (!found.length) {
        const more = detail();
        return { text: `No tool in the person's own servers matches that. Try other words, or name the server.${more.text ? `\n${more.text}` : ''}`, untrusted: true, private: true };
      }
      const lines = found.map((tool) => `- ${tool.spec.name}: ${tool.spec.description.slice(0, 120)}`);
      // The names and the servers' own short descriptions, as the model already has them: the same framing as find_app_tools.
      return { text: `Loaded, call it again.\n${LOADED_LINE}${found.map((tool) => tool.spec.name).join(', ')}\n${lines.join('\n')}`, private: true };
    },
  };
}
