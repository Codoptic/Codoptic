'use client';

import { useState } from 'react';
import { ChevronDown, ChevronUp, Eye, EyeOff, ShieldCheck } from 'lucide-react';
import { IconButton } from '@/components/ui';
import { useServerKeys } from './useServerKeys';
import { LocalModelSettings } from './LocalModelSettings';
import { getProviderDefaultModel, providerUsesCustomModel } from '@/lib/agent/utils/provider-models';
import { useDiagramStore } from '@/lib/state/store';
import { displayModelId } from '@/lib/models/names';
import {
  CUSTOM_ENDPOINT_PROVIDERS,
  MODELS_BY_PROVIDER,
  PROVIDERS,
  STATUS_WORDS,
  providerInfo,
  providerStatus,
  type ProviderStatus,
} from './providerCatalog';

const INPUT = 'w-full min-w-0 rounded-md border border-ink-700 bg-ink-900 px-2.5 py-2 text-sm text-ink-100';
const LABEL = 'mb-1 block text-[13px] text-ink-300';
const HELP = 'mt-1 text-[13px] leading-5 text-ink-400';

const DOT: Record<ProviderStatus, string> = {
  ready: 'bg-accent-cool',
  'key-set': 'bg-accent-cool',
  'needs-key': 'bg-warn',
  unreachable: 'bg-danger',
  untested: 'bg-ink-500',
};

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Models section of Settings: who answers, which model, and where the key lives. */
export function ModelsSettings() {
  const provider = useDiagramStore((s) => s.provider);
  const setProvider = useDiagramStore((s) => s.setProvider);
  const checks = useDiagramStore((s) => s.providerChecks);
  const setProviderCheck = useDiagramStore((s) => s.setProviderCheck);
  const [query, setQuery] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [busy, setBusy] = useState<'validate' | null>(null);

  const id = provider.provider;
  const info = providerInfo(id);
  const check = checks[id];
  const onServer = useServerKeys();
  const status = providerStatus(provider, check, onServer);
  const isLocal = id === 'local';
  const usesCustomModel = providerUsesCustomModel(id);
  const hasEndpoint = CUSTOM_ENDPOINT_PROVIDERS.includes(id);
  const needle = query.trim().toLowerCase();
  const matching = PROVIDERS.filter((p) => !needle || `${p.label} ${p.envVar}`.toLowerCase().includes(needle));
  // The ones that can answer come first; the rest are a list to open, not a wall to read past.
  const usable = matching.filter((p) => p.id === id || p.id === 'local' || onServer?.has(p.id) || checks[p.id]?.ok);
  const others = matching.filter((p) => !usable.includes(p));
  const [showOthers, setShowOthers] = useState(false);
  const shown = needle || showOthers || !onServer ? [...usable, ...others] : usable;

  const choose = (next: typeof id) => {
    setProvider({ provider: next, model: getProviderDefaultModel(next) });
  };

  const checkedWhen = check ? new Date(check.checkedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';

  async function onCheckKey() {
    setBusy('validate');
    try {
      const res = await fetch('/api/agent/validate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: id,
          model: usesCustomModel ? provider.customModel ?? '' : provider.model,
          apiKey: provider.apiKey || undefined,
          endpoint: provider.endpoint || undefined,
        }),
      });
      const data = (await res.json()) as { ok: boolean; error?: string };
      setProviderCheck(id, { ok: data.ok, error: data.error, checkedAt: Date.now() });
    } catch (err) {
      setProviderCheck(id, { ok: false, error: errorText(err), checkedAt: Date.now() });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-6">
      <section aria-labelledby="provider-list-heading" className="space-y-3">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <h3 id="provider-list-heading" className="text-base font-medium text-ink-100">Provider</h3>
          <input
            type="search"
            aria-label="Search providers"
            placeholder="Search providers"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="w-full rounded-md border border-ink-700 bg-ink-900 px-2.5 py-1.5 text-sm sm:w-60"
          />
        </div>
        <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {shown.map((p) => {
            const on = p.id === id;
            const s = providerStatus({ ...provider, provider: p.id, apiKey: on ? provider.apiKey : '' }, checks[p.id], onServer);
            return (
              <li key={p.id}>
                <button
                  type="button"
                  aria-pressed={on}
                  onClick={() => choose(p.id)}
                  className={`ui-target flex min-h-11 w-full items-center gap-3 rounded-lg border px-3 py-2 text-left transition-colors ${
                    on ? 'border-accent/60 bg-accent/10' : 'border-ink-700 bg-ink-850 hover:bg-ink-800'
                  }`}
                >
                  <span className={`h-2 w-2 shrink-0 rounded-full ${DOT[s]}`} aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm text-ink-100">{p.label}</span>
                  </span>
                  <span className="shrink-0 text-[13px] text-ink-300">{STATUS_WORDS[s]}</span>
                </button>
              </li>
            );
          })}
          {shown.length === 0 && <li className="text-sm text-ink-400">No provider matches “{query}”.</li>}
        </ul>
        {!needle && onServer && others.length > 0 && (
          <IconButton icon={showOthers ? ChevronUp : ChevronDown} aria-expanded={showOthers} label={showOthers ? 'Show fewer providers' : `Show ${others.length} more providers`} tip={showOthers ? 'Show fewer' : `${others.length} more`} onClick={() => setShowOthers((value) => !value)} />
        )}
      </section>

      <section aria-labelledby="default-heading" className="space-y-4 rounded-xl border border-ink-700 bg-ink-850 p-4">
        <div>
          <h3 id="default-heading" className="text-base font-medium text-ink-100">{info.label}</h3>
          <p className={HELP}>{info.note}</p>
        </div>

        {!isLocal && !usesCustomModel && (
          <div>
            <label className={LABEL} htmlFor="model-select">Model</label>
            <select
              id="model-select"
              value={provider.model}
              onChange={(e) => setProvider({ model: e.target.value })}
              className={INPUT}
            >
              {(MODELS_BY_PROVIDER[id] ?? []).map((m) => (
                <option key={m} value={m}>{displayModelId(m)}</option>
              ))}
            </select>
            <p className={HELP}>Most capable first. Pick a lower one if the top is not on your account.</p>
          </div>
        )}

        {usesCustomModel && (
          <div>
            <label className={LABEL} htmlFor="model-name">
              {id === 'foundry' ? 'Deployment name' : 'Model name'}
            </label>
            <input
              id="model-name"
              value={provider.customModel ?? provider.model}
              onChange={(e) => setProvider({ customModel: e.target.value, model: e.target.value })}
              placeholder={id === 'foundry' ? 'e.g. my-gpt-deployment' : id === 'openrouter' ? 'e.g. openai/gpt-4o' : 'e.g. deepseek-v4-pro'}
              className={INPUT}
              autoComplete="off"
            />
            <p className={HELP}>Type the exact name this provider expects.</p>
          </div>
        )}

        {!isLocal && (
          <div>
            <label className={LABEL} htmlFor="api-key">API key (optional)</label>
            <div className="flex items-center gap-2">
              <input
                id="api-key"
                type={showKey ? 'text' : 'password'}
                value={provider.apiKey}
                onChange={(e) => setProvider({ apiKey: e.target.value })}
                placeholder={info.envVar ? `Leave blank to use ${info.envVar}` : 'sk-…'}
                className={INPUT}
                autoComplete="off"
              />
              <IconButton
                icon={showKey ? EyeOff : Eye}
                label={showKey ? 'Hide key' : 'Show key'}
                pressed={showKey}
                onClick={() => setShowKey((v) => !v)}
              />
              <IconButton
                icon={ShieldCheck}
                label="Check key"
                tip="Check key works"
                tone="good"
                busy={busy === 'validate'}
                disabled={busy !== null}
                onClick={onCheckKey}
              />
            </div>
            <KeyNote status={status} checkedWhen={checkedWhen} error={check && !check.ok ? check.error : undefined} ok={check?.ok === true} />
            {info.envVar && (
              <p className={HELP}>
                Variable: <span className="break-all font-mono text-ink-300">{info.envVar}</span>
              </p>
            )}
            <p className={HELP}>
              Typed keys stay in this tab&apos;s memory, not on disk or in browser storage. They go to the local server with each run. Keys in .env.local are read by the server and never shown.
            </p>
          </div>
        )}

        {isLocal && <LocalModelSettings />}

        {hasEndpoint && (
          <details className="rounded-md border border-ink-700 bg-ink-900/60 px-3 py-2">
            <summary className="cursor-pointer text-sm text-ink-200">Advanced options</summary>
            <div className="mt-3">
              <label className={LABEL} htmlFor="endpoint">Endpoint</label>
              <input
                id="endpoint"
                value={provider.endpoint ?? ''}
                onChange={(e) => setProvider({ endpoint: e.target.value })}
                placeholder={id === 'foundry' ? 'https://<your-resource>.openai.azure.com' : 'https://openrouter.ai/api/v1'}
                className={INPUT}
              />
            </div>
          </details>
        )}
      </section>
    </div>
  );
}

export function KeyNote({ status, checkedWhen, error, ok }: { status: ProviderStatus; checkedWhen: string; error?: string; ok: boolean }) {
  if (ok) return <p className="mt-1 text-[13px] text-accent-cool" role="status">Provider accepted the key · checked at {checkedWhen}</p>;
  if (error) return <p className="mt-1 break-words text-[13px] text-danger" role="alert">Not ready at {checkedWhen}: {error}</p>;
  // The file name is kept in the tooltip: a person who needs it can find it there, the words say what happens.
  if (status === 'key-set') return <p title="Saved in .env.local on this Mac." className="mt-1 text-[13px] text-accent-cool">Your saved key is used.</p>;
  if (status === 'needs-key') return <p title="The server reads a key from .env.local on this Mac." className="mt-1 text-[13px] text-warn">No saved key yet. Type one here.</p>;
  return null;
}
