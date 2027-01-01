/**
 * The Microsoft 365 tools as a small MCP server inside Codoptic, for the coding agent. It joins the session the same way as the Google
 * server (lib/code-space/runtime/mcp/builtins.ts): an in-memory transport, no process, no token on a command line.
 *
 * The tools are Tic's (lib/tic/connectors/microsoft.ts), so a fix is made once. Hints are the Google server's (hintsFor): a read says so,
 * a send or overwrite says destructive. Results are text from others: the runtime frames them as outside text.
 */
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { microsoftTools } from '../tic/connectors/microsoft';
import { hintsFor } from '../google/server';
import type { MicrosoftDeps } from './client';
import { APPS, type MicrosoftAppId } from './scopes';
import { MICROSOFT_BUILTIN_NAME } from './codeSpec';
import { codeNames, type MicrosoftNames } from './names';
import type { BuiltinAction } from '../code-space/runtime/mcp/appGate';

export const MICROSOFT_SERVER_NAME = MICROSOFT_BUILTIN_NAME;
export const MICROSOFT_SERVER_VERSION = '1.0.0';

/** The Microsoft server for one run. `apps` names the switched-on apps; a tool of any other app is not listed. */
export function createMicrosoftServer(deps: MicrosoftDeps = {}, apps?: readonly MicrosoftAppId[]): Server {
  const switches = apps ? (Object.fromEntries(APPS.map((app) => [app, apps.includes(app)])) as Partial<Record<MicrosoftAppId, boolean>>) : undefined;
  // The names learned here are the ones the gate (describeMicrosoftCall) shows for the same chats and files.
  const tools = microsoftTools(true, deps, switches, codeNames);
  const server = new Server({ name: MICROSOFT_SERVER_NAME, version: MICROSOFT_SERVER_VERSION }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.map((tool) => ({ name: tool.spec.name, description: tool.spec.description, inputSchema: tool.spec.inputSchema as { type: 'object'; properties?: Record<string, object> }, annotations: hintsFor(tool) })),
  }));
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const tool = tools.find((t) => t.spec.name === request.params.name);
    if (!tool) return { content: [{ type: 'text', text: 'That tool is not in Codoptic’s Microsoft 365 set.' }], isError: true };
    const outcome = await tool.run((request.params.arguments ?? {}) as Record<string, unknown>, { ticId: 'code', via: 'mac' });
    return { content: [{ type: 'text', text: outcome.text }], isError: outcome.failed === true };
  });
  return server;
}

/** Why a send or an overwrite can't be asked about yet: the person would see only an id. Said to the model, which can put it right. */
function unnamed(tool: string, input: Record<string, unknown>, names: MicrosoftNames): string | undefined {
  if (tool === 'teams_send_chat' && !names.chatName(String(input.chat_id ?? ''))) return 'The person has to see which chat this is. Call teams_chats first, then send again. Nothing was sent.';
  if (tool === 'files_overwrite' && !names.fileName(String(input.id ?? ''), typeof input.site === 'string' ? input.site : undefined)) return 'The person has to see which file this is. Call files_read first, then overwrite it. Nothing was changed.';
  return undefined;
}

/**
 * What a call of Codoptic's Microsoft server does, read from its input the same way as the card (describe(input)). A name of another
 * server gives nothing. A tool this server does not have gives 'undefined', so the gate asks.
 */
export function describeMicrosoftCall(toolName: string, input: unknown, names: MicrosoftNames = codeNames): BuiltinAction | undefined {
  const prefix = `mcp__${MICROSOFT_SERVER_NAME}__`;
  if (!toolName.startsWith(prefix)) return undefined;
  const short = toolName.slice(prefix.length);
  const all = Object.fromEntries(APPS.map((app) => [app, true])) as Partial<Record<MicrosoftAppId, boolean>>;
  const tool = microsoftTools(true, {}, all, names).find((item) => item.spec.name === short);
  if (!tool) return undefined;
  const { kind, preview } = tool.describe((input ?? {}) as Record<string, unknown>);
  const refuse = unnamed(short, (input ?? {}) as Record<string, unknown>, names);
  return { kind: kind as BuiltinAction['kind'], preview, ...(refuse ? { refuse } : {}) };
}
