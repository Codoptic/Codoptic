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

/**
 * The providers the server has a key for, and the default it uses, from the same read-only route. Null when the server does not
 * answer, so the caller can say so instead of guessing.
 */
export async function askServerProviderSetup(baseUrl: string, headers: Record<string, string>, fetcher: typeof fetch): Promise<{ defaultProvider: string | null; configured: string[] } | null> {
  try {
    const response = await fetcher(`${baseUrl}/api/health/providers`, { headers, signal: AbortSignal.timeout(3000) });
    if (!response.ok) return null;
    const json = (await response.json().catch(() => null)) as { defaultProvider?: unknown; providers?: unknown } | null;
    if (!json) return null;
    const defaultProvider = typeof json.defaultProvider === 'string' && /^[a-z]+$/.test(json.defaultProvider.trim().toLowerCase()) ? json.defaultProvider.trim().toLowerCase() : null;
    const configured = Array.isArray(json.providers)
      ? json.providers.map((item) => (item && typeof item === 'object' ? (item as { id?: unknown }).id : undefined)).filter((id): id is string => typeof id === 'string' && /^[a-z]+$/.test(id))
      : [];
    return { defaultProvider, configured };
  } catch {
    return null;
  }
}

/**
 * The provider a run uses when the person names none: the server's default when the server has it set up; otherwise the first
 * provider it has set up. Only when the server says nothing about its set-up providers is the server's default, or freerouter, used as it is.
 */
export function setUpProvider(serverDefault: string | null, configured: string[]): string {
  if (serverDefault && (configured.length === 0 || configured.includes(serverDefault))) return serverDefault;
  return configured[0] ?? serverDefault ?? 'freerouter';
}
