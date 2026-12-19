import path from 'node:path';
import { diagnosticsWanted, languageIdFor, specForFile } from './servers';
import { serverFor, takeLspAnnouncements } from './manager';
import type { LspDiagnostic } from './client';

/**
 * Errors a language server reports for a file an edit just changed, and that the edit introduced.
 *
 * Like the TypeScript check (agent/typeDiagnostics.ts), the file is checked twice, with its text from before the edit
 * and after, and only the difference is reported: errors that were already there are noise the model cannot act on.
 * Matching is by code and message with multiplicity, never by line, because an edit shifts every line below it.
 * A server that is slow, missing or still installing yields no note rather than a wrong "clean" claim, and the whole
 * step has a time limit so an edit never waits on a language server for long.
 */
const BUDGET_MS = 9_000;
const WAIT_MS = 4_000;
const MAX_ISSUES = 5;
const SLOW_STRIKES = 3;

const strikes = new Map<string, number>();

const sameKey = (item: LspDiagnostic) => `${item.code ?? ''}:${item.message}`;

export function newErrors(before: LspDiagnostic[], after: LspDiagnostic[]): LspDiagnostic[] {
  const remaining = new Map<string, number>();
  for (const item of before) if (item.severity === 'error') remaining.set(sameKey(item), (remaining.get(sameKey(item)) ?? 0) + 1);
  const fresh: LspDiagnostic[] = [];
  for (const item of after) {
    if (item.severity !== 'error') continue;
    const left = remaining.get(sameKey(item)) ?? 0;
    if (left > 0) {
      remaining.set(sameKey(item), left - 1);
      continue;
    }
    fresh.push(item);
  }
  return fresh;
}

export function formatLspIssues(file: string, label: string, issues: LspDiagnostic[]): string {
  if (!issues.length) return '';
  return [
    `New ${label} errors this edit introduced in ${file} (the edit is applied; fix them, or ignore them only if a later edit in your plan resolves them):`,
    ...issues.slice(0, MAX_ISSUES).map((issue) => `- ${file}:${issue.line}:${issue.column}${issue.code ? ` [${issue.code}]` : ''} ${issue.message}${issue.source ? ` (${issue.source})` : ''}`),
    ...(issues.length > MAX_ISSUES ? [`- … and ${issues.length - MAX_ISSUES} more`] : []),
  ].join('\n');
}

/** The note to add to an edit result: empty when there is nothing to say. */
export async function lspNoteForEdit(root: string, relativePath: string, before: string | undefined, after: string): Promise<string> {
  const lines: string[] = [];
  try {
    const absolute = path.resolve(root, relativePath);
    const outcome = await Promise.race([
      checkEdit(root, absolute, relativePath, before, after),
      new Promise<string>((resolve) => {
        const timer = setTimeout(() => resolve(''), BUDGET_MS);
        timer.unref?.();
      }),
    ]);
    if (outcome) lines.push(outcome);
  } catch {
    // A language server problem must never fail an edit.
  }
  for (const message of takeLspAnnouncements()) lines.push(message);
  return lines.join('\n');
}

async function checkEdit(root: string, absolute: string, relativePath: string, before: string | undefined, after: string): Promise<string> {
  // Decide before starting anything: a TypeScript edit has its own check, so it must not start or install a server.
  const wanted = specForFile(absolute);
  if (!wanted || !diagnosticsWanted(wanted, absolute)) return '';
  const state = await serverFor(root, absolute);
  if (state.status === 'off') return '';
  if (state.status === 'installing') return `The ${state.spec.label} language server is being installed (pinned, no install scripts). Diagnostics for ${state.spec.label} edits start once it is ready.`;
  if (state.status === 'unavailable') return '';
  const { client, spec } = state;
  if ((strikes.get(spec.id) ?? 0) >= SLOW_STRIKES) return '';
  const languageId = languageIdFor(spec, absolute);
  const baseline = before === undefined ? { settled: true, items: [] as LspDiagnostic[] } : await client.syncAndDiagnose(absolute, before, languageId, { waitMs: WAIT_MS });
  const current = await client.syncAndDiagnose(absolute, after, languageId, { waitMs: WAIT_MS });
  if (!current.settled) {
    strikes.set(spec.id, (strikes.get(spec.id) ?? 0) + 1);
    return '';
  }
  strikes.set(spec.id, 0);
  // Without a settled baseline the comparison is unsafe: every old error would look new.
  if (!baseline.settled) return '';
  return formatLspIssues(relativePath, spec.label, newErrors(baseline.items, current.items));
}

export function resetLspPostEdit(): void {
  strikes.clear();
}
