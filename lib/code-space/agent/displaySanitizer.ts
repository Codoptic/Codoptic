const MAX_DISPLAY_CHARS = 260;

export function sanitizeAgentDisplayText(text: string | undefined | null): string {
  if (!text) return '';
  const normalized = text.replace(/\r\n/g, '\n').trim();
  if (!normalized) return '';

  const subagent = normalizeSubagentFailure(normalized);
  if (subagent) return subagent;

  const completionSummary = extractAttemptCompletionSummary(normalized);
  if (completionSummary) return sanitizeAgentDisplayText(completionSummary);

  // The model's own words are shown, not replaced by a canned message chosen from them (keyword-gate audit #1: "Fixed
  // the broken workspace panel, so the run can now execute commands" was shown as "commands cannot start"). Whether a
  // command could start is in the tool results, and the verdict says so.
  let cleaned = normalized
    .replace(/\battempt_completion\s*\(([^)]*)\)/gi, (_match, args: string) => extractSummaryFromArgs(args) || 'Completion recorded.')
    .replace(/\bsuccess\s*=\s*(?:true|false)\b/gi, '')
    .replace(/\bcompletedOriginalRequest\s*=\s*(?:true|false)\b/gi, '')
    .replace(/\bsummary\s*=\s*("[^"]*"|'[^']*'|[^,\n)]+)/gi, (_match, value: string) => stripQuotes(value))
    .replace(/\bSubagent failed:\s*/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

  cleaned = stripVerboseSections(cleaned);
  return capSentence(cleaned);
}

/**
 * A message the agent wrote to the person: shown whole, with its own paragraphs, lists and code. Only the wrapper of a
 * completion call that leaked into the text is taken off. Status lines use sanitizeAgentDisplayText, which is one short
 * sentence; using that here cut every reply at 260 characters and ran its lists into one line.
 */
export function agentMessageText(text: string | undefined | null): string {
  // The lines that open and close a file written as plain text are for the harness, not the reader.
  const whole = text?.replace(/\r\n/g, '\n').replace(/^[^\S\n]*@@(?:FILE_TEXT|END_OF_FILE)@@[^\S\n]*(?:\n|$)/gm, '').trim();
  if (!whole) return '';
  if (/^(?:Subagent failed:|attempt_completion\s*\()/i.test(whole)) return sanitizeAgentDisplayText(whole);
  return whole;
}

export function sanitizeAgentDetailText(text: string | undefined | null): string | undefined {
  const cleaned = sanitizeAgentDisplayText(text);
  return cleaned || undefined;
}

export function agentDisplayDedupeKey(text: string): string {
  const cleaned = sanitizeAgentDisplayText(text).toLowerCase();
  if (!cleaned) return '';
  return cleaned.replace(/`[^`]+`/g, '`path`').replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();
}

export function conciseValidationOutput(output: string | undefined | null): string | undefined {
  if (!output?.trim()) return undefined;
  const sanitized = sanitizeAgentDisplayText(output);
  if (sanitized && sanitized !== output.trim()) return sanitized;
  const firstUsefulLine = output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line && !/^>?\s*(npm|yarn|pnpm|node)\b/i.test(line));
  return capSentence(firstUsefulLine || output.trim(), 220);
}

function extractAttemptCompletionSummary(text: string): string | null {
  const match = text.match(/attempt_completion\s*\(([\s\S]*?)\)/i);
  if (!match) return null;
  return extractSummaryFromArgs(match[1] ?? '');
}

function extractSummaryFromArgs(args: string): string | null {
  const summaryMatch = args.match(/\bsummary\s*=\s*("([^"]*)"|'([^']*)'|([^,\n)]+))/i);
  return stripQuotes(summaryMatch?.[1] ?? '').trim() || null;
}

function normalizeSubagentFailure(text: string): string | null {
  const match = text.match(/Subagent failed:\s*([^:]+):\s*([\s\S]*)/i);
  if (!match) return null;
  const role = humanizeRole(match[1] ?? 'helper');
  const detail = match[2] ?? '';
  const unwrappedDetail = extractAttemptCompletionSummary(detail) || detail;
  const cleanDetail = sanitizeAgentDisplayText(unwrappedDetail);
  return cleanDetail ? `${role} reported: ${cleanDetail}` : `${role} could not complete its helper task.`;
}

function stripVerboseSections(text: string): string {
  const sectionIndex = text.search(/\b(Summary of intent and actions|Evidence inspected|DoD status|Validation plan|Next steps|Options for you)\b/i);
  return sectionIndex > 0 ? text.slice(0, sectionIndex).trim() : text;
}

function stripQuotes(value: string): string {
  return value.trim().replace(/^["']|["']$/g, '');
}

function humanizeRole(role: string): string {
  const cleaned = role.trim().replace(/[-_]+/g, ' ') || 'helper';
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

function capSentence(text: string, limit = MAX_DISPLAY_CHARS): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (normalized.length <= limit) return normalized;
  const cut = normalized.slice(0, limit);
  const sentenceEnd = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('? '), cut.lastIndexOf('! '));
  return sentenceEnd > 80 ? cut.slice(0, sentenceEnd + 1).trim() : `${cut.trimEnd()}...`;
}
