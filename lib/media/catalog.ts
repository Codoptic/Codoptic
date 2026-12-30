import type { Estimate, ImageRequest, MediaProvider, ModelInfo, Tier } from './types';

/**
 * Picture models. Prices are only listed when a provider page confirmed them; otherwise null, and the card says the price
 * is unknown. Request formats live in the adapters, each with its documentation page named.
 */
export const MODELS: ModelInfo[] = [
  { id: 'local/z-image-turbo', apiModel: 'z-image-turbo', provider: 'local', tier: 'local', label: 'Z-Image Turbo on this Mac', perImageUsd: 0, supportsEdit: false, maxReferences: 0, unavailable: null },
  { id: 'cloudflare/flux-1-schnell', apiModel: 'cloudflare/flux-1-schnell', provider: 'freerouter', tier: 'free', label: 'FLUX.1 schnell (FreeRouter, free)', perImageUsd: 0, supportsEdit: false, maxReferences: 0, unavailable: null },
  { id: 'cloudflare/flux-2-klein-9b', apiModel: 'cloudflare/flux-2-klein-9b', provider: 'freerouter', tier: 'free', label: 'FLUX.2 klein 9B (FreeRouter, free)', perImageUsd: 0, supportsEdit: false, maxReferences: 0, unavailable: null },
  { id: 'cloudflare/flux-2-dev', apiModel: 'cloudflare/flux-2-dev', provider: 'freerouter', tier: 'free', label: 'FLUX.2 dev (FreeRouter, free)', perImageUsd: 0, supportsEdit: false, maxReferences: 0, unavailable: null },
  { id: 'openai/gpt-image-2.6-flare', apiModel: 'gpt-image-2.6-flare', provider: 'openai', tier: 'paid', label: 'OpenAI image model (paid)', perImageUsd: null, supportsEdit: false, maxReferences: 0, unavailable: null },
  { id: 'openrouter/openai/gpt-image-2', apiModel: 'openai/gpt-image-2', provider: 'openrouter', tier: 'paid', label: 'GPT Image 2 via OpenRouter (paid)', perImageUsd: null, supportsEdit: false, maxReferences: 0, unavailable: null },
  { id: 'gemini/gemini-3.1-flash-image', apiModel: 'gemini-3.1-flash-image', provider: 'gemini', tier: 'paid', label: 'Gemini image model (paid)', perImageUsd: null, supportsEdit: false, maxReferences: 0, unavailable: 'Codoptic does not call Gemini for pictures yet: its request format is not confirmed on the official page.' },
];

export interface Availability {
  /** Saved or env key for a provider, '' when none. */
  key(provider: MediaProvider): string;
  /** The local runner's address from Settings, or '' when none is set. */
  localEndpoint: string;
}

export interface Route {
  model: ModelInfo;
  tier: Tier;
  /** Paid jobs ask once for each job, with the model and estimate. */
  needsApproval: boolean;
  estimate: Estimate;
}

const TIER_ORDER: Tier[] = ['local', 'free', 'paid'];

/** Why a model cannot be used now, or null when it can. Plain words, for the Settings page and for refusals. */
export function unavailableReason(model: ModelInfo, avail: Availability): string | null {
  if (model.unavailable) return model.unavailable;
  if (model.provider === 'local') {
    if (!avail.localEndpoint) return 'No local picture runner is set. Add its address in the Pictures section below; it must be on this Mac.';
    return null;
  }
  if (model.provider === 'freerouter') return avail.key('freerouter') ? null : 'Add a FreeRouter key in Models and keys to use the free pictures.';
  if (!avail.key(model.provider)) return `Add your ${providerName(model.provider)} key in Models and keys to use this paid model.`;
  return null;
}

export function providerName(provider: MediaProvider): string {
  return { local: 'local', freerouter: 'FreeRouter', openai: 'OpenAI', gemini: 'Gemini', openrouter: 'OpenRouter' }[provider];
}

export function estimateFor(model: ModelInfo, count: number): Estimate {
  if (model.perImageUsd === null) {
    return { count, currency: 'USD', totalUsd: null, basis: 'The price for this model is not confirmed, so the cost is unknown.' };
  }
  const total = Math.round(model.perImageUsd * count * 10000) / 10000;
  return { count, currency: 'USD', totalUsd: total, basis: model.tier === 'paid' ? `${count} x $${model.perImageUsd} per picture` : 'No charge' };
}

function fits(model: ModelInfo, req: Pick<ImageRequest, 'op' | 'references'>): boolean {
  if (req.op === 'edit' && !model.supportsEdit) return false;
  return req.references.length <= model.maxReferences;
}

/**
 * Picks the route: a model the person named if it is usable, otherwise local, then free, then paid, each in catalogue order.
 * Returns a reason string when nothing fits.
 */
export function chooseRoute(req: Pick<ImageRequest, 'op' | 'references' | 'count' | 'model'>, avail: Availability, models: ModelInfo[] = MODELS): Route | { error: string } {
  const usable = models.filter((m) => fits(m, req) && unavailableReason(m, avail) === null);
  let chosen: ModelInfo | undefined;
  if (req.model) {
    // An unknown name falls back to the automatic choice: small models should not fail on a near miss.
    const named = models.find((m) => m.id === req.model);
    if (named) {
      const why = unavailableReason(named, avail);
      if (why) return { error: why };
      if (!fits(named, req)) return { error: `${named.label} cannot do this: ${req.op === 'edit' ? 'it does not edit pictures, or it takes fewer reference pictures' : 'it takes fewer reference pictures'}.` };
      chosen = named;
    }
  }
  chosen ??= TIER_ORDER.flatMap((tier) => usable.filter((m) => m.tier === tier))[0];
  if (!chosen) return { error: req.op === 'edit' ? 'No usable picture model can edit pictures. Check the picture models in Settings.' : 'No picture model is usable. Check the picture models in Settings.' };
  return { model: chosen, tier: chosen.tier, needsApproval: chosen.tier === 'paid', estimate: estimateFor(chosen, req.count) };
}

/** Each model with its plain-words status, for the Settings section. */
export function modelStatus(avail: Availability): Array<{ model: ModelInfo; available: boolean; reason: string | null }> {
  return MODELS.map((model) => {
    const reason = unavailableReason(model, avail);
    return { model, available: reason === null, reason };
  });
}
