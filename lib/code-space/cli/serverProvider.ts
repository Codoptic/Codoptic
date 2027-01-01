/**
 * Which model provider a terminal run uses when none is named. The order is the flag, then this shell's CODOPTIC_PROVIDER,
 * then the running server's own default (CODOPTIC_DEFAULT_PROVIDER on the server), and freerouter when none answers.
 */
export function chooseProvider(flag: string | undefined, shellEnv: string | undefined, serverDefault: string | null | undefined): string {
  return flag || shellEnv || serverDefault || 'freerouter';
}

/**
 * The server's default provider, read from its read-only providers route. Null when the server does not answer or names
 * nothing usable, so the caller falls back to freerouter. Only a plain provider name is accepted.
 */
export async function askServerDefaultProvider(baseUrl: string, headers: Record<string, string>, fetcher: typeof fetch): Promise<string | null> {
  try {
    const response = await fetcher(`${baseUrl}/api/health/providers`, { headers, signal: AbortSignal.timeout(3000) });
    if (!response.ok) return null;
    const json = (await response.json().catch(() => null)) as { defaultProvider?: unknown } | null;
    const value = typeof json?.defaultProvider === 'string' ? json.defaultProvider.trim().toLowerCase() : '';
    return /^[a-z]+$/.test(value) ? value : null;
  } catch {
    return null;
  }
}
