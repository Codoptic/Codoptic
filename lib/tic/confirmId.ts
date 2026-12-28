/**
 * The name a passkey confirmation is given: a digest of the exact action, so a yes for one request cannot be spent on
 * another. Worked out the same way on the phone and on the Mac; no Node-only modules, the phone page imports it.
 */
function stable(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>).filter(([, item]) => item !== undefined).sort(([a], [b]) => (a < b ? -1 : 1));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`).join(',')}}`;
}

export async function confirmId(action: unknown): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(stable(action)));
  return `tic-${Array.from(new Uint8Array(bytes).slice(0, 20), (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}
