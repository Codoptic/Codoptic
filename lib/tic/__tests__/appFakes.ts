/** Fakes for connected apps: a plugins view that can change, a permission lookup over it, and sessions that never leave the test. */
import type { CallOutcome, DiscoveredTool } from '@/lib/code-space/runtime/mcp/session';
import type { AppTool, ConnectedApp, Permission, PluginsView, ToolKind } from '@/lib/plugins/types';
import type { AppsPort } from '../connectors/apps';
import type { McpLike } from '../connectors/mcp';

export const DEFAULTS = { read: 'allow', write: 'ask' } as const;

export function appTool(name: string, kind: ToolKind = 'read', permission: Permission = 'ask', alwaysAsks = false): AppTool {
  return { name, description: `${name} for the app.`, kind, permission, alwaysAsks };
}

export function connectedApp(id: string, tools: AppTool[], extra: Partial<ConnectedApp> = {}): ConnectedApp {
  return {
    id,
    name: id.charAt(0).toUpperCase() + id.slice(1),
    catalogue: null,
    where: `https://${id}.example.com/mcp`,
    state: 'on',
    tools,
    defaults: { ...DEFAULTS },
    agents: { code: true, tic: true },
    ...extra,
  };
}

/** A view whose permissions the test may change between calls. */
export function fakePort(connected: ConnectedApp[], catalogue: PluginsView['catalogue'] = []) {
  const view: PluginsView = { connected, catalogue };
  const calls = { act: 0 };
  const port: AppsPort = {
    pluginsView: async () => view,
    act: async () => {
      calls.act += 1;
      return { ok: false, says: 'not in this test' };
    },
    permissionFor: async (serverId, tool) => {
      const app = view.connected.find((item) => item.id === serverId);
      const found = app?.tools.find((item) => item.name === tool);
      if (!found) return { permission: 'block', alwaysAsks: false, kind: 'read', known: false };
      return { permission: found.permission, alwaysAsks: found.alwaysAsks, kind: found.kind, known: true };
    },
  };
  return { port, view, calls };
}

export interface FakeApp {
  /** What the app lists. */
  tools: DiscoveredTool[];
  /** Runs a call; the default answers with the tool's name. */
  call?: (name: string, args: Record<string, unknown>) => Promise<CallOutcome>;
  /** Thrown by start() or by every call, for a sign-in that ended or a server that is down. */
  startError?: Error;
  callError?: Error;
  /** start() never answers, as a slow app does. */
  hang?: boolean;
}

export const listed = (name: string, description = `${name} for the app.`): DiscoveredTool => ({
  name,
  description,
  inputSchema: { type: 'object', properties: { query: { type: 'string' } }, additionalProperties: true },
});

/** Opens fake sessions by app id. `opened` records each app whose session was started. */
export function fakeOpen(apps: Record<string, FakeApp>, opened: string[] = []): (app: ConnectedApp) => McpLike {
  return (app) => {
    const fake = apps[app.id] ?? { tools: [] };
    return {
      start: async () => {
        opened.push(app.id);
        if (fake.hang) await new Promise(() => undefined);
        if (fake.startError) throw fake.startError;
      },
      listTools: async () => ({ tools: fake.tools, rejected: [] }),
      callTool: async (name: string, args: Record<string, unknown>) => {
        if (fake.callError) throw fake.callError;
        return fake.call ? fake.call(name, args) : { text: `ran ${name}`, isError: false, truncated: false, originalBytes: 0 };
      },
      close: async () => undefined,
    } as unknown as McpLike;
  };
}
