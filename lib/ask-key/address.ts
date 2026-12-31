/**
 * The only addresses the ask box may show: Codoptic itself, on 127.0.0.1, at the port it runs on. Anything else opens in
 * the default browser. The Swift helper applies the same rule (extensions/ask-key/main.swift), and the test covers this copy.
 */
export const askBoxAddress = (port: number): string => `http://127.0.0.1:${port}/ask`;

export function isCodopticAddress(url: string, port: number): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return parsed.protocol === 'http:'
    && parsed.hostname === '127.0.0.1'
    && parsed.port === String(port)
    && parsed.username === ''
    && parsed.password === '';
}
