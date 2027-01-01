/**
 * The Google server for the coding agent, as a built-in spec. It exists only when Code's Google switch is on (off by default, so a
 * person who used Google in Tic does not start sending what Code reads to an online model by themselves). It lists only the apps
 * whose switch is on.
 */
import { appsOn } from './scopes';
import type { BuiltinServerSpec } from '../code-space/runtime/mcp/configFile';

export const GOOGLE_BUILTIN_NAME = 'codoptic-google';
/** The line a person sees where Tool servers are listed, when Google is on for Code but the folder is not trusted yet (B3). */
export const GOOGLE_UNTRUSTED_REASON = 'Not used here: this folder is not trusted yet. Trust the folder, and Code can use Google in it.';
const TIMEOUT_MS = 60_000;

export interface GoogleSwitches {
  on?: boolean;
  code?: boolean;
  apps?: Partial<Record<'gmail' | 'calendar' | 'drive' | 'docs' | 'sheets' | 'slides' | 'files', boolean>>;
}

/** The built-in spec for Code, or nothing when Code may not use Google. */
export function googleCodeSpec(google: GoogleSwitches | undefined): BuiltinServerSpec | undefined {
  if (google?.on !== true || google.code !== true) return undefined;
  const apps = appsOn(google.apps);
  if (apps.length === 0) return undefined;
  return { transport: 'builtin', builtin: 'google', apps, name: GOOGLE_BUILTIN_NAME, scope: 'user', timeoutMs: TIMEOUT_MS, timeoutDefaulted: true };
}
