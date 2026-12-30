/** FreeRouter's own names pick a model for each request, so they say what they pick by. */
const AUTOMATIC: Record<string, string> = { 'fr-code': 'Automatic, for code', 'fr-quality': 'Automatic, best quality', 'fr-auto': 'Automatic, any task', 'fr-fast': 'Automatic, fastest' };

/** "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b" says who serves it twice; the last part is the model. */
export function shortModelName(model: string): string {
  return AUTOMATIC[model] ?? (model.split('/').pop() || model).replace(/:free$/, '');
}

/** The same model from two places differs only in who serves it, which FreeRouter puts first in its name. */
const SERVED_BY: Record<string, string> = { nvidia: 'NVIDIA', openrouter: 'OpenRouter', groq: 'Groq', cerebras: 'Cerebras', cloudflare: 'Cloudflare', google: 'Google', mistral: 'Mistral' };
export function servedBy(model: string, all: readonly string[]): string {
  const twice = all.filter((other) => shortModelName(other) === shortModelName(model)).length > 1;
  const by = model.split('/')[0] ?? '';
  return twice ? `served by ${SERVED_BY[by] ?? by}` : '';
}

export function modelHint(model: string, all: readonly string[], provider: string): string {
  return [provider, servedBy(model, all)].filter(Boolean).join(', ');
}

/** The hint for one row of a provider's list: the provider on its first row only; the rest say only who serves them, where two share a name. */
export function modelHintInGroup(model: string, all: readonly string[], provider: string, first: boolean): string {
  return first ? modelHint(model, all, provider) : servedBy(model, all);
}

/** The id as the person reads it: a doubled provider prefix ("nvidia/nvidia/x") shows once. The id that is sent or stored is never changed. */
export function displayModelId(model: string): string {
  return model.replace(/^([^/]+)\/\1\//, '$1/');
}
