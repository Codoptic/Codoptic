/**
 * The address as given when it is a web link (http or https), else null. An address from outside the app goes through
 * this before it reaches an href, so a javascript: or data: address never becomes a clickable link.
 */
export function webAddress(raw: string | null | undefined): string | null {
  const text = raw?.trim();
  if (!text) return null;
  try {
    const { protocol } = new URL(text);
    return protocol === 'http:' || protocol === 'https:' ? text : null;
  } catch {
    return null;
  }
}
