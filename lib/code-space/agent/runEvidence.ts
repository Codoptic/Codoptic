/**
 * What the agent's browser showed, as the run view keeps it: a screenshot to open, or console lines with their levels.
 * Built from the run's own events (browser.screenshot.created, browser.console.message), so a reloaded page rebuilds it.
 */
export interface RunConsoleLine {
  /** The level in words a person reads: Error, Warning, Info, Debug or Log. */
  levelLabel: string;
  /** The page's text, shown as plain text. */
  text: string;
}

export type RunEvidence =
  | { kind: 'screenshot'; runId: string; artifactId: string; url: string; title: string }
  | { kind: 'console'; lines: RunConsoleLine[]; omitted: number };

/** Playwright reports a console line's type; these are the levels a person needs named. Anything else reads as Log. */
export function consoleLevelLabel(level: string): string {
  switch (level) {
    case 'error':
      return 'Error';
    case 'warning':
    case 'warn':
      return 'Warning';
    case 'info':
      return 'Info';
    case 'debug':
      return 'Debug';
    default:
      return 'Log';
  }
}

function textField(value: unknown, max: number): string {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

/** The evidence a runtime event carries, or null for an event that is not browser evidence. Malformed payloads give null. */
export function evidenceFromRuntimeEvent(type: string, payload: unknown, runId: string): RunEvidence | null {
  const record = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : null;
  if (!record) return null;
  if (type === 'browser.screenshot.created') {
    const artifact = record.artifact as { artifactId?: unknown } | undefined;
    const artifactId = typeof artifact?.artifactId === 'string' ? artifact.artifactId : '';
    if (!artifactId) return null;
    return { kind: 'screenshot', runId, artifactId, url: textField(record.url, 2000), title: textField(record.title, 300) };
  }
  if (type === 'browser.console.message') {
    const messages = Array.isArray(record.messages) ? record.messages : [];
    const lines = messages
      .filter((line): line is { level?: unknown; text?: unknown } => Boolean(line) && typeof line === 'object')
      .map((line) => ({ levelLabel: consoleLevelLabel(textField(line.level, 40)), text: textField(line.text, 500) }));
    const omitted = typeof record.omitted === 'number' && Number.isFinite(record.omitted) ? Math.max(0, Math.floor(record.omitted)) : 0;
    return { kind: 'console', lines, omitted };
  }
  return null;
}
