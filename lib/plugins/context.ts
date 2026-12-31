import { defaultTokenStore, type TokenStore } from '../code-space/runtime/mcp/oauth';
import type { FetchLike } from '@modelcontextprotocol/client';
import { pluginPaths, type PluginPaths } from './permissions';

/**
 * What the plugins service reads and writes. The page and both agents use the defaults. Tests replace the paths, the store and the
 * network (fetch), so nothing reaches the person's own list, Keychain or a real app.
 */
export interface PluginContext {
  paths: PluginPaths;
  /** Made when first needed, so the page's view never touches the Keychain. */
  store?: TokenStore;
  fetch?: FetchLike;
  now?: () => number;
  /** How long a browser sign-in waits for the person. Five minutes unless a test asks for less. */
  signInTtlMs?: number;
}

export const defaultContext = (over: Partial<PluginContext> = {}): PluginContext => ({ paths: pluginPaths(), ...over });

export const storeOf = (ctx: PluginContext): TokenStore => ctx.store ?? defaultTokenStore();
export const clockOf = (ctx: PluginContext): number => (ctx.now ?? Date.now)();
