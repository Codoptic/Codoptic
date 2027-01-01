import type { AutonomyLevel } from '@/lib/code-space/domain';
import type { PluginsView } from '@/lib/plugins/types';
import { gateAppTool, gateBuiltinTool, type AppGate, type AppToolAnswer, type AppToolRule } from './appGate';
import { describeGoogleCall, GOOGLE_SERVER_NAME } from '../../../google/server';
import { describeMicrosoftCall, MICROSOFT_SERVER_NAME } from '../../../microsoft/server';

/**
 * The Plugins page as one run reads it: which person-list apps the coding agent may start, and each tool's answer. A page that
 * cannot be read changes nothing: every server keeps today's rule.
 */
export interface AppSeams {
  pluginsView?: () => Promise<PluginsView | null>;
  permissionFor?: (serverId: string, tool: string) => Promise<AppToolAnswer>;
}

export interface AppRunPlan {
  view: PluginsView | null;
  /** Whether a configured server may start for this run. Only person-list apps can be switched off here. */
  include(server: { name: string; scope: string }): boolean;
}

let registered: AppSeams | null = null;

/** Replaces where the Plugins page is read from, for a test. Null goes back to the page itself. */
export function setAppSeams(seams: AppSeams | null): void {
  registered = seams;
}

/** The Plugins page itself, loaded when a run first needs it. */
const PAGE: AppSeams = {
  pluginsView: async () => (await import('@/lib/plugins/service')).pluginsView(),
  permissionFor: async (serverId, tool) => (await import('@/lib/plugins/permissions')).permissionFor(serverId, tool),
};

/** Where this run reads the Plugins page. A test reads none unless it has its own state folder: never the person's own. */
export function currentAppSeams(): AppSeams {
  if (registered) return registered;
  return process.env.VITEST && !process.env.CODOPTIC_STATE_DIR ? {} : PAGE;
}

function appsOn(view: PluginsView | null) {
  return new Map((view?.connected ?? []).map((item) => [item.id, item] as const));
}

/** Reads the page once, before the servers start, so that an app switched off is never started. */
export async function planAppRun(seams: AppSeams = currentAppSeams()): Promise<AppRunPlan> {
  const view = await readView(seams);
  const apps = appsOn(view);
  return {
    view,
    include(server) {
      if (server.scope !== 'user') return true;
      const app = apps.get(server.name);
      if (!app) return true;
      return app.agents.code && app.state !== 'off';
    },
  };
}

async function readView(seams: AppSeams): Promise<PluginsView | null> {
  try {
    return (await seams.pluginsView?.()) ?? null;
  } catch {
    return null;
  }
}

/**
 * Reads each person-list tool's answer once the servers are running and their tools are known. A tool that has no answer
 * keeps today's rule. `personServers` are the servers that came from the person's own list (scope user).
 */
export async function finishAppRun(
  plan: AppRunPlan,
  tools: Array<{ name: string; server: string }>,
  personServers: ReadonlySet<string>,
  seams: AppSeams,
  signedOut: () => ReadonlySet<string>,
): Promise<AppRun> {
  const apps = appsOn(plan.view);
  const rules = new Map<string, AppToolRule>();
  for (const tool of tools) {
    const app = apps.get(tool.server);
    if (!app || !personServers.has(tool.server)) continue;
    const shortName = tool.name.slice(`mcp__${tool.server}__`.length);
    let answer: AppToolAnswer | null = null;
    try {
      answer = (await seams.permissionFor?.(tool.server, shortName)) ?? null;
    } catch {
      answer = null;
    }
    rules.set(tool.name, { server: tool.server, tool: shortName, answer, agentOn: app.agents.code && app.state !== 'off' });
  }
  return new AppRun(rules, [...apps.values()].filter((app) => app.agents.code && app.state === 'on').map((app) => app.name), signedOut, new Set(apps.keys()));
}

/** The run's view of the apps: each tool's rule, which apps are connected, and which sign-ins ended. */
export class AppRun {
  constructor(
    private readonly rules: ReadonlyMap<string, AppToolRule>,
    private readonly connectedNames: readonly string[],
    private readonly signedOut: () => ReadonlySet<string>,
    private readonly appIdSet: ReadonlySet<string> = new Set(),
  ) {}

  private readonly suggested = new Set<string>();

  /** Whether a server is an app on the person's Plugins page (its sign-in can be fixed there). */
  isApp(server: string): boolean {
    return this.appIdSet.has(server);
  }

  /** Every app on the person's Plugins page, connected or not, by id. */
  appIds(): string[] {
    return [...this.appIdSet];
  }

  /** Apps this run suggested connecting. A later run is told about any of them that is connected by then. */
  noteSuggested(ids: readonly string[]): void {
    for (const id of ids) this.suggested.add(id);
  }

  gateFor(name: string, autonomy: AutonomyLevel, readOnlyMode = false, input?: unknown): AppGate {
    // Codoptic's own Google server has no Plugins page entry: it gets its own rule, read from the call's input (never from {}).
    if (name.startsWith(`mcp__${GOOGLE_SERVER_NAME}__`)) return gateBuiltinTool(name, describeGoogleCall(name, input), autonomy, readOnlyMode);
    // Codoptic's Microsoft 365 server: the same gate, read from the call's input.
    if (name.startsWith(`mcp__${MICROSOFT_SERVER_NAME}__`)) return gateBuiltinTool(name, describeMicrosoftCall(name, input), autonomy, readOnlyMode);
    const rule = this.rules.get(name);
    return gateAppTool(rule, autonomy, Boolean(rule && this.signedOut().has(rule.server)), readOnlyMode);
  }

  /** Not listed, found or run: a tool the Plugins page blocks, or an app switched off for the agent. */
  visible(name: string): boolean {
    const rule = this.rules.get(name);
    if (!rule) return true;
    return rule.agentOn && rule.answer?.permission !== 'block';
  }

  /** One line for the system prompt, naming the apps that are connected. Empty when none is, so ordinary runs do not grow. */
  promptLine(): string {
    if (!this.connectedNames.length) return '';
    const names = this.connectedNames.slice(0, 12).join(', ');
    return `Connected apps: ${names}. Find their tools with tool_search.`;
  }

  /** Apps that are connected and on for the agent, by name. */
  connected(): string[] {
    return [...this.connectedNames];
  }
}

/** A run with no apps: every tool keeps today's rule, and the prompt is not changed. */
export function noAppRun(): AppRun {
  return new AppRun(new Map(), [], () => new Set());
}
