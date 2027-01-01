import type { ProviderId } from '@/lib/agent/providers/types';

/**
 * The provider a person who has chosen none starts with: the server's own default when it has a key, else the first that has one.
 * The page used to start on FreeRouter always, so with only another provider's key set the first message ended in "no API key found"
 * (a real run, 1 Jan 2027). Null: nothing is set up, or the server did not say, and the page stays as it is.
 */
export function firstProvider(answer: unknown): ProviderId | null {
  const { providers, defaultProvider } = (answer ?? {}) as { providers?: unknown; defaultProvider?: unknown };
  const ready = Array.isArray(providers) ? providers.map((one) => (one as { id?: unknown })?.id).filter((id): id is ProviderId => typeof id === 'string') : [];
  return ready.find((id) => id === defaultProvider) ?? ready[0] ?? null;
}
