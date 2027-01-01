/**
 * The "Connected apps" line the coding agent reads. Codoptic's own Google and Microsoft 365 servers are not Plugins-page apps, so
 * the line used to leave them out: the model then saw no Google and searched the repository for "sheet" (V5_E point 1). Each one
 * is named here in plain words, with its apps on, and the switch for making files is named when it is off.
 */
import { appLabels as googleAppLabels } from '@/lib/google/cardState';
import { appLabels as microsoftAppLabels } from '@/lib/microsoft/cardState';
import type { BuiltinServerSpec } from './configFile';

type GoogleApps = Parameters<typeof googleAppLabels>[0];
type MicrosoftApps = Parameters<typeof microsoftAppLabels>[0];

/** A built-in server's name with its apps on, as the model reads it: "Google (Gmail, Sheets)". */
function builtinName(spec: BuiltinServerSpec): string {
  if (spec.builtin === 'google') return `Google (${googleAppLabels(spec.apps as GoogleApps)})`;
  return `Microsoft 365 (${microsoftAppLabels(spec.apps as MicrosoftApps)})`;
}

/** The note when a built-in server can not make or change files because that switch is off. Empty otherwise. */
export function filesNote(spec: BuiltinServerSpec): string {
  if (spec.builtin !== 'google' || spec.apps.includes('files')) return '';
  return 'Making and changing Google files is off: to turn it on, open the Plugins page, the Google card, Apps, and switch on "Make and edit files".';
}

/** The line for the system prompt: the connected apps and built-in servers, where to find their tools, and any switch that is off. Empty when there are none. */
export function connectedAppsLine(appNames: readonly string[], builtins: readonly BuiltinServerSpec[]): string {
  const names = [...appNames, ...builtins.map(builtinName)];
  if (!names.length) return '';
  const notes = builtins.map(filesNote).filter(Boolean);
  return [`Connected apps: ${names.slice(0, 12).join(', ')}. Find their tools with tool_search.`, ...notes].join(' ');
}

/** The built-in server's own line, for a test or a note: its name and, when making files is off, the switch. */
export function builtinLine(spec: BuiltinServerSpec): string {
  return [`${builtinName(spec)}.`, filesNote(spec)].filter(Boolean).join(' ');
}
