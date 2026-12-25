import type { ToolRefusal } from '@/lib/agent/providers/types';

/**
 * What a run asked for and was refused: a call blocked by the autonomy level or the shell policy, one the person rejected, one nobody
 * answered in time. The model's final words are its own, and QA pass 3 (QA-06) found a summary saying a command ran when it had been
 * blocked. This is kept by the harness from the tool results, and the person is told what did not run whatever the summary says.
 */
export interface RefusedCall {
  name: string;
  input: Record<string, unknown>;
}

interface Entry {
  label: string;
  why: string;
}

const WHY: Record<ToolRefusal, string> = {
  mode: 'blocked in Confirm mode',
  rejected: 'you rejected it',
  unanswered: 'nobody answered the approval in time',
  needs_approval: 'it needs approval at this autonomy level',
  always_blocked: 'it is blocked at every autonomy level',
};
const MAX_LISTED = 20;
const MAX_LABEL = 120;

function labelOf(call: RefusedCall): string {
  const input = call.input ?? {};
  const command = typeof input.command === 'string' ? input.command : '';
  const first = Array.isArray(input.edits) && input.edits[0] && typeof (input.edits[0] as { path?: unknown }).path === 'string' ? String((input.edits[0] as { path: string }).path) : '';
  const target = command || (typeof input.path === 'string' ? input.path : '') || first;
  const text = target ? `${call.name}: ${target}` : call.name;
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > MAX_LABEL ? `${flat.slice(0, MAX_LABEL - 1)}…` : flat;
}

export class RefusedWork {
  private readonly entries = new Map<string, Entry>();

  /** Record the outcome of one call: a refusal is kept, and a later success of the same call clears it. */
  note(call: RefusedCall, result: { isError?: boolean; refused?: ToolRefusal }): void {
    const key = `${call.name}\u0000${JSON.stringify(call.input ?? {})}`;
    if (!result.isError) {
      this.entries.delete(key);
      return;
    }
    if (result.refused) this.entries.set(key, { label: labelOf(call), why: WHY[result.refused] });
  }

  /** The line to add under the summary, or '' when nothing was refused. It is added whatever the summary says: the record is the harness's own. */
  footnote(): string {
    const open = [...this.entries.values()];
    if (!open.length) return '';
    const shown = open.slice(0, MAX_LISTED).map((entry) => `- ${entry.label} (${entry.why})`);
    const more = open.length > MAX_LISTED ? `\n- ${open.length - MAX_LISTED} more` : '';
    return `Did not run:\n${shown.join('\n')}${more}`;
  }
}
