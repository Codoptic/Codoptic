/**
 * A tool's annotations are the server's own claim about what the tool does. They are shown on the approval card in plain
 * words and never grant anything: approval still depends on the person's answer and the pinned description and schema.
 */
export interface McpToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  openWorldHint?: boolean;
}

/** Keeps only the three hints as booleans; anything else the server sent is dropped. */
export function readAnnotations(raw: unknown): McpToolAnnotations {
  if (!raw || typeof raw !== 'object') return {};
  const source = raw as Record<string, unknown>;
  const out: McpToolAnnotations = {};
  if (typeof source.readOnlyHint === 'boolean') out.readOnlyHint = source.readOnlyHint;
  if (typeof source.destructiveHint === 'boolean') out.destructiveHint = source.destructiveHint;
  if (typeof source.openWorldHint === 'boolean') out.openWorldHint = source.openWorldHint;
  return out;
}

/** True when the approved server said the tool only reads, and did not also say it may delete. */
export function mcpToolReadsOnly(annotations: McpToolAnnotations | undefined): boolean {
  return annotations?.readOnlyHint === true && annotations.destructiveHint !== true;
}

/**
 * The plain-words phrases for the card. Each starts "the server says" in the caller's text, so the person reads them as a claim.
 * A tool that says it only reads is not also said to delete.
 */
export function annotationPhrases(annotations: McpToolAnnotations | undefined): string[] {
  if (!annotations) return [];
  const phrases: string[] = [];
  if (annotations.readOnlyHint === true) phrases.push('says it only reads');
  else if (annotations.destructiveHint === true) phrases.push('may delete or change things');
  if (annotations.openWorldHint === true) phrases.push('reaches other services');
  return phrases;
}
