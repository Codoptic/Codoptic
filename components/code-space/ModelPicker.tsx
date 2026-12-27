'use client';

import { ChevronDown, Cpu, KeyRound } from 'lucide-react';
import { MODELS_BY_PROVIDER, PROVIDERS, modelInUse } from '@/components/settings/providerCatalog';
import { useServerKeys } from '@/components/settings/useServerKeys';
import { Menu, type MenuItem } from '@/components/ui';
import { getApiKey } from './workspace/helpers';
import { useDiagramStore } from '@/lib/state/store';

/** FreeRouter's own names pick a model for each request, so they say what they pick by. */
const AUTOMATIC: Record<string, string> = { 'fr-code': 'Automatic, for code', 'fr-quality': 'Automatic, best quality', 'fr-auto': 'Automatic, any task', 'fr-fast': 'Automatic, fastest' };

/** "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b" says who serves it twice; the last part is the model. */
export function shortModelName(model: string): string {
  return AUTOMATIC[model] ?? (model.split('/').pop() || model).replace(/:free$/, '');
}

/** The same model from two places differs only in who serves it, which FreeRouter puts first in its name. */
const SERVED_BY: Record<string, string> = { nvidia: 'NVIDIA', openrouter: 'OpenRouter', groq: 'Groq', cerebras: 'Cerebras', cloudflare: 'Cloudflare', google: 'Google', mistral: 'Mistral' };
export function modelHint(model: string, all: readonly string[], provider: string): string {
  const twice = all.filter((other) => shortModelName(other) === shortModelName(model)).length > 1;
  const by = model.split('/')[0] ?? '';
  return twice ? `${provider}, served by ${SERVED_BY[by] ?? by}` : provider;
}

/** Which model the next message goes to. Lists only providers that have a key; the rest are one step away in Settings. */
export function ModelPicker({ locked, onMore }: { locked: boolean; onMore: () => void }) {
  const provider = useDiagramStore((s) => s.provider);
  const setProvider = useDiagramStore((s) => s.setProvider);
  const onServer = useServerKeys();
  const now = modelInUse(provider);
  const usable = PROVIDERS.filter((item) => item.id === provider.provider || onServer?.has(item.id) || Boolean(getApiKey(item.id)));
  const items: MenuItem[] = usable.flatMap((item, group) => {
    const current = item.id === provider.provider;
    // A provider whose model is typed in Settings has no list here, only what is set now.
    const models = MODELS_BY_PROVIDER[item.id]?.length ? MODELS_BY_PROVIDER[item.id]! : current ? [now] : [];
    const listed = current && !models.includes(now) ? [now, ...models] : models;
    return listed.map((model, index): MenuItem => ({
      id: `${item.id}:${model}`,
      label: shortModelName(model),
      hint: modelHint(model, listed, item.label),
      icon: Cpu,
      checked: current && model === now,
      separated: group > 0 && index === 0,
      onSelect: () => {
        if (!current || model !== now) setProvider({ provider: item.id, model, ...(item.id === 'deepseek' ? { customModel: model } : {}) });
      },
    }));
  });
  return (
    <Menu
      label="Model"
      side="top"
      align="end"
      width={320}
      search="Find a model"
      note={locked ? 'The run that is working keeps its model. This is for your next message.' : undefined}
      items={[...items, { id: 'more', label: 'Keys, other models, instructions', icon: KeyRound, tone: 'go', separated: true, onSelect: onMore }]}
      trigger={(props) => (
        <button {...props} data-model-picker type="button" aria-label={`Model: ${shortModelName(now)}. Change`} className="ui-row inline-flex h-8 min-w-0 items-center gap-1.5 rounded-lg px-2 text-[13px] text-ink-300 hover:bg-ink-800 aria-expanded:bg-ink-800">
          <Cpu size={16} strokeWidth={1.9} aria-hidden className="shrink-0 text-accent" />
          <span className="max-w-[11rem] truncate ui-fit-roomy">{shortModelName(now)}</span>
          <ChevronDown size={14} aria-hidden className="shrink-0 text-ink-500" />
        </button>
      )}
    />
  );
}
