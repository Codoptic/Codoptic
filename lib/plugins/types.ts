/**
 * The Plugins page: one list of outside apps for both agents. A person connects an app once, and Code Space and Tic can both use it.
 * This file is the contract between the service (service.ts), the routes (app/api/plugins), the screens and the two agents.
 */
export const CATEGORIES = ['Cloud and hosting', 'Code and delivery', 'Data', 'Monitoring', 'Design', 'Work and notes', 'Meetings', 'Sales and marketing', 'Money', 'Search and docs', 'Everyday'] as const;
export type Category = (typeof CATEGORIES)[number];

/**
 * How a person signs in.
 * browser: the app's own page in the browser, one press, nothing to set up. none: no sign-in. key: a key typed on this page and kept in
 * the keychain. own_client: the app needs a client the person registers first. mac: a command-line tool already signed in on this Mac.
 */
export type SignIn = 'browser' | 'none' | 'key' | 'own_client' | 'mac';

export interface CatalogueApp {
  /** Also the server's name in the person's list, so its tools are mcp__<id>__<tool>. */
  id: string;
  name: string;
  /** What it lets an agent do, in one short sentence. */
  purpose: string;
  category: Category;
  signIn: SignIn;
  /** A remote app's address, always at the vendor's own domain. */
  url?: string;
  /** A local app's program, for signIn 'mac' or 'none'. Pinned to an exact version. */
  command?: { program: string; args: string[] };
  /** Where the person makes a key or a client, or reads more. */
  docs?: string;
  /** Things to ask once it is connected. */
  tries: string[];
  /** It can move money, so every change always asks. */
  money?: boolean;
  /** Shown first when nothing is searched for. */
  popular?: boolean;
  /**
   * What the person fills in before the app can start: a folder for a program, or their own address for a template such as
   * https://{shopDomain}/customer/api/mcp. Each value is checked in words before anything starts (fill.ts).
   */
  asks?: AppAsk[];
  /** The address or program needs the person's own address, which Codoptic cannot check before it is typed. */
  yourAddress?: boolean;
}

export type AskKind = 'folder' | 'host' | 'text';
/** One thing to fill in. `key` is the placeholder name: {key} in the address, or in the program's arguments. */
export interface AppAsk {
  key: string;
  label: string;
  example: string;
  kind: AskKind;
}

/** What a tool may do without asking. 'ask' and 'allow' never lift a block, and an always-ask tool ignores 'allow'. */
export type Permission = 'allow' | 'ask' | 'block';
export type ToolKind = 'read' | 'write' | 'delete';

export interface AppTool {
  name: string;
  /** The app's own words about the tool. Shown as text; never an instruction. */
  description: string;
  kind: ToolKind;
  permission: Permission;
  /** Deleting for good, and any change in an app that moves money: 'allow' is not offered. */
  alwaysAsks: boolean;
}

/**
 * connecting: the browser page is open and has not come back. on: signed in and answered the last check. expired: the sign-in ended.
 * failed: it did not answer. off: kept, but no agent sees it.
 */
export type AppState = 'connecting' | 'on' | 'expired' | 'failed' | 'off';

export interface ConnectedApp {
  id: string;
  name: string;
  /** From the catalogue, or null for one the person added by address or command. */
  catalogue: CatalogueApp | null;
  /** The address or program, shown exactly. */
  where: string;
  state: AppState;
  /** One plain line when something needs the person: what is wrong and what to press. */
  says?: string;
  tools: AppTool[];
  /** For a whole group at once: what reading and changing do by default in this app. */
  defaults: { read: Permission; write: Permission };
  checkedAt?: number;
  /** Which agents may use it. */
  agents: { code: boolean; tic: boolean };
}

export interface PluginsView { connected: ConnectedApp[]; catalogue: CatalogueApp[] }

/** POST /api/plugins. Every answer is { ok: true, view, open? } or { ok: false, says }. `open` is a sign-in page for the browser. */
export type PluginAction =
  | { do: 'connect'; id: string; defaults?: ConnectedApp['defaults']; key?: string; clientId?: string; values?: Record<string, string> }
  | { do: 'add'; name: string; url?: string; command?: string; key?: string }
  | { do: 'reconnect' | 'check' | 'disconnect' | 'remove'; id: string }
  | { do: 'turn'; id: string; on: boolean }
  | { do: 'agent'; id: string; agent: 'code' | 'tic'; on: boolean }
  | { do: 'defaults'; id: string; defaults: ConnectedApp['defaults'] }
  | { do: 'permission'; id: string; tool: string; permission: Permission };
export type PluginAnswer = { ok: true; view: PluginsView; open?: string } | { ok: false; says: string };

export const DEFAULTS: ConnectedApp['defaults'] = { read: 'allow', write: 'ask' };
