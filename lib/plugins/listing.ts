import { catalogueApp } from './catalogue';
import type { CatalogueApp } from './types';
import { readMcpConfigFile, type McpServerSpec } from '../code-space/runtime/mcp/configFile';
import { USER_MCP_FILE } from '../code-space/runtime/mcp/userServers';

/**
 * The apps in the person's own list (~/.codoptic/mcp.json), each under its id. An entry is a catalogue app only when its address or
 * program is the catalogue's own; an app with the same name that the person added is not taken for one.
 */
export interface ListedApp {
  id: string;
  spec: McpServerSpec;
  catalogue: CatalogueApp | null;
}

export const defaultUserFile = (): string => USER_MCP_FILE();

function sameAddress(a: string, b: string): boolean {
  try {
    return new URL(a).href === new URL(b).href;
  } catch {
    return false;
  }
}

export function catalogueOf(spec: McpServerSpec): CatalogueApp | null {
  const app = catalogueApp(spec.name);
  if (!app) return null;
  // Addresses are compared as parsed: the list's own entry is normalised (a trailing slash on the origin), the catalogue's is not.
  if (spec.transport === 'http') return app.url !== undefined && sameAddress(app.url, spec.url) ? app : null;
  const program = app.command;
  if (!program || spec.transport !== 'stdio') return null;
  return program.program === spec.command && JSON.stringify(program.args) === JSON.stringify(spec.args ?? []) ? app : null;
}

/** Every app in the list. A list that cannot be read is an empty list: the page still opens and says nothing is connected. */
export async function listedApps(userFile: string = defaultUserFile()): Promise<ListedApp[]> {
  const read = await readMcpConfigFile(userFile, 'user');
  if (!read.ok) return [];
  return read.servers.map((spec) => ({ id: spec.name, spec, catalogue: catalogueOf(spec) }));
}

export async function listedApp(id: string, userFile: string = defaultUserFile()): Promise<ListedApp | undefined> {
  return (await listedApps(userFile)).find((app) => app.id === id);
}
