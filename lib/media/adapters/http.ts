import { BadProviderReply, ProviderRefusal } from '../types';
import { providerRefusalText } from '../safety';

/**
 * Reads a provider's JSON reply. A page of HTML, a non-JSON body or a missing body is never taken as a picture, even with
 * status 200. A 400 or 403 that carries the provider's own error message is that provider's refusal, passed on as text.
 */
export async function readJsonReply<T>(res: Response): Promise<T> {
  const type = res.headers.get('content-type') ?? '';
  const raw = await res.text();
  let body: unknown = null;
  if (type.includes('json') || raw.trimStart().startsWith('{')) {
    try {
      body = JSON.parse(raw);
    } catch {
      body = null;
    }
  }
  if (!res.ok) {
    const message = (body as { error?: { message?: unknown } } | null)?.error?.message;
    if (typeof message === 'string' && (res.status === 400 || res.status === 403)) throw new ProviderRefusal(providerRefusalText(message));
    throw new BadProviderReply(`The provider returned HTTP ${res.status}.`);
  }
  if (body === null || typeof body !== 'object') {
    throw new BadProviderReply(type.includes('html') || raw.trimStart().startsWith('<') ? 'The provider sent a web page instead of a picture.' : 'The provider sent a reply that is not JSON.');
  }
  return body as T;
}

/** Decodes base64 to bytes, or throws a reply error when the text is not base64. */
export function decodeBase64(value: unknown): Uint8Array {
  if (typeof value !== 'string' || !/^[A-Za-z0-9+/=\s]+$/.test(value)) throw new BadProviderReply('The provider did not send picture data.');
  return new Uint8Array(Buffer.from(value, 'base64'));
}

/** A data URL for an input picture. The picture type comes from its bytes, never from a name. */
export function dataUrl(bytes: Uint8Array, mime: string): string {
  return `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`;
}
