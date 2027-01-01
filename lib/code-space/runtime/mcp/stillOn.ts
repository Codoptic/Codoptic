import { mcpServerFingerprint } from '../mcpApproval';
import type { McpServerSpec } from './configFile';

/** Why a server a card was made with may not be used any more, or null. `listed` and the approval are read at the time of the call. */
export async function serverStillOn(made: McpServerSpec, listed: readonly McpServerSpec[], isApproved: (current: McpServerSpec) => Promise<boolean>): Promise<string | null> {
  const current = listed.find((item) => item.name === made.name && item.scope === made.scope);
  if (!current) return 'it is no longer in your tool servers';
  if (current.disabled) return 'it is turned off in your tool servers';
  if (mcpServerFingerprint(current) !== mcpServerFingerprint(made)) return 'its set-up changed since this card was made, so ask for the card again';
  if (!(await isApproved(current))) return 'it is no longer approved in Codoptic';
  return null;
}
