'use client';

import { EFFORT_OPTIONS, effortLabel } from '@/lib/agent/providers/effort';
import { useState } from 'react';
import { Field, field, Segmented } from '@/components/ui';
import type { ActResult } from '@/lib/remote/types';
import type { PhoneDefaults } from '@/lib/remote/settingsModels';
import { keep, keptAt } from '../kept';
import { changePage, PageState, Said, useReadPage } from './settingsApi';
import type { PageProps } from './SettingsScreen';

interface ModelsView { providers: Array<{ id: string; state: string }>; models: string[]; defaults: PhoneDefaults }

const NAMES: Record<string, string> = { freerouter: 'FreeRouter', openai: 'OpenAI', anthropic: 'Anthropic', gemini: 'Gemini', foundry: 'Foundry', grok: 'Grok', mistral: 'Mistral', deepseek: 'DeepSeek', nvidia: 'NVIDIA', openrouter: 'OpenRouter' };

/** The default model and effort for new sessions started from the phone. Each change saves at once. */
export function ModelsPage({ live, onSaid }: PageProps) {
  const { loaded, reload, set } = useReadPage<ModelsView>('models');
  const [said, setSaid] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async (next: PhoneDefaults, before: PhoneDefaults, apply: (value: ModelsView) => ModelsView) => {
    set(apply);
    setBusy(true);
    setSaid(null);
    const result: ActResult = await changePage('models', { ...next });
    setBusy(false);
    if (result.ok) {
      setSaid(null);
      // What was last chosen in New session gives way to a default chosen since.
      const last = keptAt<Record<string, unknown>>('setup');
      if (last) keep('setup', { ...last, ...next });
      onSaid(result);
    } else {
      setSaid(`Not saved. ${result.said}`);
      set((value) => ({ ...value, defaults: before }));
    }
  };

  return (
    <PageState loaded={loaded} reload={reload}>
      {(view) => (
        <div className="space-y-6">
          <section aria-labelledby="answering" className="space-y-2">
            <h2 id="answering" className="text-[15px] font-medium text-ink-100">Who can answer now</h2>
            {view.providers.length ? (
              <ul className="divide-y divide-ink-700 rounded-2xl border border-ink-700">
                {view.providers.map((provider) => (
                  <li key={provider.id} className="flex min-h-11 items-center justify-between gap-3 px-4 py-2 text-base text-ink-100">
                    <span>{NAMES[provider.id] ?? provider.id}</span>
                    <span className="text-[13px] text-ink-400">{provider.state === 'env' ? 'Set on your Mac' : 'Saved on your Mac'}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-base leading-6 text-ink-300">No provider has a key yet. Add one on the API keys page.</p>
            )}
          </section>

          <section aria-labelledby="defaults" className="space-y-3">
            <h2 id="defaults" className="text-[15px] font-medium text-ink-100">New sessions from your phone</h2>
            <Field label="Model">
              <select
                className={`${field} min-h-11`}
                disabled={!live || busy}
                value={view.defaults.model}
                onChange={(event) => {
                  const model = event.target.value as PhoneDefaults['model'];
                  void save({ ...view.defaults, model }, view.defaults, (now) => ({ ...now, defaults: { ...now.defaults, model } }));
                }}
              >
                <option value="">Your Mac’s default</option>
                {view.models.map((model) => <option key={model} value={model}>{model}</option>)}
              </select>
            </Field>
            <Segmented
              label="Effort"
              value={view.defaults.effort}
              options={EFFORT_OPTIONS.map((item) => (item.id === 'off' ? { ...item, label: effortLabel('off', 'freerouter', '') } : item))}
              onChange={(effort) => { if (live && !busy) void save({ ...view.defaults, effort }, view.defaults, (now) => ({ ...now, defaults: { ...now.defaults, effort } })); }}
              className="w-full"
            />
            <Said text={said} />
            <p className="text-[13px] leading-5 text-ink-400">Changes apply to sessions started after this. Sessions already running keep their model.</p>
          </section>
        </div>
      )}
    </PageState>
  );
}
