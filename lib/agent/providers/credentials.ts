import { codopticEnv, firstPoolKey, POOL_PREFIXES, type PoolId } from './keyPool';
import type { ProviderId } from './types';
import { checkOutboundModelUrl } from '@/lib/security/outboundUrl';
import { savedProviderKey } from './savedKeyStore';

export const PROVIDER_POOL: Record<ProviderId, PoolId> = {
  freerouter: 'freerouter',
  openai: 'openai',
  anthropic: 'anthropic',
  gemini: 'gemini',
  foundry: 'foundry',
  grok: 'grok',
  local: 'local',
  mistral: 'mistral',
  deepseek: 'deepseek',
  nvidia: 'nvidia',
  openrouter: 'openrouter',
};

/**
 * Resolve the API key for a provider: an explicit UI key wins, then any numbered env
 * slot (`FREE_ROUTER_API_KEY`, `FREE_ROUTER_API_KEY_1..N`, …). Pool-backed providers
 * rotate across every slot at call time; this value only proves one is configured.
 */
export function resolveProviderApiKey(id: ProviderId, explicit?: string): string {
  // The environment's key wins; a key saved from Settings is only the fallback.
  return firstPoolKey(PROVIDER_POOL[id], explicit) || savedProviderKey(id);
}

/** Every env var name a provider reads its keys from, for error messages. */
export function providerKeyHint(id: ProviderId): string {
  const prefixes = POOL_PREFIXES[PROVIDER_POOL[id]];
  return `${prefixes[0]} (or ${prefixes[0]}_1..N)`;
}


/** Server-side env var that pins each provider's endpoint, when one is configured. */
const PROVIDER_ENDPOINT_ENV: Partial<Record<ProviderId, string[]>> = {
  foundry: ['FOUNDRY_ENDPOINT'],
  grok: ['GROK_API_BASE'],
  deepseek: ['DEEPSEEK_ENDPOINT'],
  nvidia: ['NVIDIA_ENDPOINT', 'NVIDIA_NIM_BASE_URL'],
  openrouter: ['OPENROUTER_ENDPOINT'],
  mistral: ['MISTRAL_ENDPOINT'],
  freerouter: ['FREE_ROUTER_BASE_URL'],
  openai: ['OPENAI_BASE_URL'],
  local: ['LOCAL_LLM_BASE_URL'],
};

/** Hosts each provider's server keys may be sent to without a client-supplied key. */
const PROVIDER_DEFAULT_HOSTS: Partial<Record<ProviderId, string[]>> = {
  freerouter: ['free-router-mauve.vercel.app'],
  nvidia: ['integrate.api.nvidia.com'],
  openai: ['api.openai.com'],
  anthropic: ['api.anthropic.com'],
  gemini: ['generativelanguage.googleapis.com'],
  grok: ['api.x.ai'],
  deepseek: ['api.deepseek.com'],
  openrouter: ['openrouter.ai'],
  mistral: ['api.mistral.ai'],
};

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export function isLoopbackUrl(url: string): boolean {
  const host = hostOf(url);
  return host !== null && LOOPBACK.has(host);
}

/** An address on the person's own network: the private IPv4 ranges, IPv6 unique-local, or an mDNS `.local` name. */
export function isPrivateLanHost(host: string): boolean {
  if (/\.local$/.test(host) || /^\[f[cd][0-9a-f]{2}:/.test(host)) return true;
  const parts = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(host);
  if (!parts) return false;
  const [first, second] = [Number(parts[1]), Number(parts[2])];
  return first === 10 || (first === 172 && second >= 16 && second <= 31) || (first === 192 && second === 168);
}

function hostOf(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return parsed.hostname.toLowerCase();
  } catch {
    return null;
  }
}

export type EndpointResolution = { ok: true; endpoint?: string } | { ok: false; error: string };

/**
 * Pick the endpoint a provider call goes to.
 *
 * Root Cause vs Logic: routes took `endpoint` from the request body and paired it with the
 * server's pooled key, so any page that could reach the API could aim a request at its own host
 * and receive the key in the Authorization header. A client endpoint is now honoured only when
 * the client also sent its own key, or when it points at a host the server already trusts for
 * that provider (its configured env endpoint, its public default, or loopback for `local`).
 */
export function resolveProviderEndpoint(
  id: ProviderId,
  clientEndpoint?: string | null,
  clientApiKey?: string | null,
  // The same files the keys come from: a key only in .env.local must count as held (QA, 25 Dec 2026).
  env: Record<string, string | undefined> = codopticEnv(),
): EndpointResolution {
  const configured = (PROVIDER_ENDPOINT_ENV[id] ?? []).map((name) => env[name]?.trim()).find(Boolean);
  const requested = clientEndpoint?.trim();
  if (!requested) return { ok: true, endpoint: configured || undefined };

  const host = hostOf(requested);
  if (!host) return { ok: false, error: 'Endpoint must be an http(s) URL.' };
  // A key of the caller's own lets them pick the host, but not a cloud metadata or link-local address.
  const outbound = checkOutboundModelUrl(requested);
  if (!outbound.ok) return { ok: false, error: outbound.error };
  if (clientApiKey?.trim()) return { ok: true, endpoint: requested };

  const trusted = new Set<string>(PROVIDER_DEFAULT_HOSTS[id] ?? []);
  const configuredHost = configured ? hostOf(configured) : null;
  if (configuredHost) trusted.add(configuredHost);
  if (id === 'local' && LOOPBACK.has(host)) return { ok: true, endpoint: requested };
  if (trusted.has(host)) return { ok: true, endpoint: requested };
  // A model server elsewhere on the person's network may run without a key. Only while the server holds no local key,
  // so there is none that could be sent there.
  const holdsLocalKey = Object.entries(env).some(([name, value]) => /^LOCAL_MODEL_API_KEY(_\d+)?$/.test(name) && value?.trim());
  if (id === 'local' && isPrivateLanHost(host) && !holdsLocalKey) return { ok: true, endpoint: requested };
  return {
    ok: false,
    error: `A custom ${id} endpoint needs its own API key in the request; server keys are only sent to the configured ${id} endpoint.`,
  };
}
