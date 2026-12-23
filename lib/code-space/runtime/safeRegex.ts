import { runInNewContext } from 'node:vm';

/** How long one match of a model-written pattern may take before it is given up. */
export const REGEX_TIMEOUT_MS = 200;

/**
 * Tests a pattern the model wrote against program output. A pattern that is not valid is matched as plain text, and one
 * that backtracks past the time limit is treated the same way, so it cannot stall the server.
 */
export function safeTest(pattern: string, flags: string, text: string): boolean {
  try {
    return Boolean(runInNewContext('new RegExp(p, f).test(t)', { p: pattern, f: flags, t: text }, { timeout: REGEX_TIMEOUT_MS }));
  } catch {
    return flags.includes('i') ? text.toLowerCase().includes(pattern.toLowerCase()) : text.includes(pattern);
  }
}
