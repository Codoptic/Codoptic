/**
 * The Google tools as a small MCP server inside Codoptic. The coding agent reaches them through the same road as every other app:
 * the session joins this server with an in-memory transport (lib/code-space/runtime/mcp/builtins.ts). No process starts, and no token
 * passes through a command or an environment.
 *
 * Tools are the same ones Tic has (lib/tic/connectors/google.ts), so a fix is made once. Each tool carries honest hints: a read says
 * readOnlyHint, a change or a send or delete says otherwise, and a send or delete says destructiveHint. The app's own permission rules
 * (Allow, Ask, Block) read these hints as for any other app. Results are text from others: the runtime frames them as outside text.
 */
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { googleTools } from '../tic/connectors/google';
import type { TicTool } from '../tic/tool';
import type { GoogleDeps } from './client';
import { APPS, type AppId } from './scopes';

export const GOOGLE_SERVER_NAME = 'codoptic-google';
export const GOOGLE_SERVER_VERSION = '1.0.0';

/** The hints a tool carries. A read only reads; a change alters but does not delete; a send or a delete may not be undone. */
export function hintsFor(tool: TicTool): { readOnlyHint: boolean; destructiveHint: boolean; openWorldHint: boolean } {
  const kind = tool.describe({}).kind;
  return {
    readOnlyHint: kind === 'read',
    destructiveHint: kind === 'send' || kind === 'delete' || kind === 'buy',
    openWorldHint: true,
  };
}

/** The Google server for one run. `apps` names the switched-on apps; a tool of any other app is not listed. */
export function createGoogleServer(deps: GoogleDeps = {}, apps?: readonly AppId[]): Server {
  const switches = apps ? (Object.fromEntries(APPS.map((app) => [app, apps.includes(app)])) as Partial<Record<AppId, boolean>>) : undefined;
  const tools = googleTools(true, deps, switches);
  const server = new Server({ name: GOOGLE_SERVER_NAME, version: GOOGLE_SERVER_VERSION }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.map((tool) => ({ name: tool.spec.name, description: tool.spec.description, inputSchema: tool.spec.inputSchema as { type: 'object'; properties?: Record<string, object> }, annotations: hintsFor(tool) })),
  }));
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const tool = tools.find((t) => t.spec.name === request.params.name);
    if (!tool) return { content: [{ type: 'text', text: 'That tool is not in Codoptic’s Google set.' }], isError: true };
    const outcome = await tool.run((request.params.arguments ?? {}) as Record<string, unknown>, { ticId: 'code', via: 'mac' });
    return { content: [{ type: 'text', text: outcome.text }], isError: outcome.failed === true };
  });
  return server;
}

/**
 * What a call of Codoptic's Google server does, read from its input the same way as the card (describe(input)). A name of another
 * server gives nothing. A tool this server does not have gives 'undefined', so the gate asks.
 */
export function describeGoogleCall(toolName: string, input: unknown): { kind: 'read' | 'change' | 'send' | 'delete' | 'buy'; preview?: string } | undefined {
  const prefix = `mcp__${GOOGLE_SERVER_NAME}__`;
  if (!toolName.startsWith(prefix)) return undefined;
  const short = toolName.slice(prefix.length);
  const all = Object.fromEntries(APPS.map((app) => [app, true])) as Partial<Record<AppId, boolean>>;
  const tool = googleTools(true, {}, all).find((item) => item.spec.name === short);
  if (!tool) return undefined;
  const { kind, preview } = tool.describe(input as Record<string, unknown> | undefined);
  return { kind: kind as 'read' | 'change' | 'send' | 'delete' | 'buy', preview };
}
