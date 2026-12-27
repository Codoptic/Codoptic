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
