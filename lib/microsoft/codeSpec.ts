/**
 * The Microsoft 365 server for the coding agent, as a built-in spec. It exists only when Code's Microsoft switch is on (off by default,
 * as Google's is: a person who used Microsoft in Tic does not start sending what Code reads to an online model by themselves). It lists
 * only the apps whose switch is on.
 */
import { appsOn } from './scopes';
import type { BuiltinServerSpec } from '../code-space/runtime/mcp/configFile';

export const MICROSOFT_BUILTIN_NAME = 'codoptic-microsoft';
const TIMEOUT_MS = 60_000;

export interface MicrosoftSwitches {
  on?: boolean;
  code?: boolean;
  apps?: Partial<Record<'mail' | 'calendar' | 'teams' | 'channels' | 'files', boolean>>;
}

/** The built-in spec for Code, or nothing when Code may not use Microsoft. */
export function microsoftCodeSpec(microsoft: MicrosoftSwitches | undefined): BuiltinServerSpec | undefined {
  if (microsoft?.on !== true || microsoft.code !== true) return undefined;
  const apps = appsOn(microsoft.apps);
  if (apps.length === 0) return undefined;
  return { transport: 'builtin', builtin: 'microsoft', apps, name: MICROSOFT_BUILTIN_NAME, scope: 'user', timeoutMs: TIMEOUT_MS, timeoutDefaulted: true };
}
