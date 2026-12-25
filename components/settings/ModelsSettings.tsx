'use client';

import { useState } from 'react';
import { ChevronDown, ChevronUp, Eye, EyeOff, ShieldCheck, Wifi } from 'lucide-react';
import { Button, IconButton } from '@/components/ui';
import { useServerKeys } from './useServerKeys';
import { getProviderDefaultModel, providerUsesCustomModel } from '@/lib/agent/utils/provider-models';
import { useDiagramStore, type ProviderCheck, type ProviderConfig } from '@/lib/state/store';
import {
  CUSTOM_ENDPOINT_PROVIDERS,
  MODELS_BY_PROVIDER,
  PROVIDERS,
  STATUS_WORDS,
  providerInfo,
  providerStatus,
  type ProviderStatus,
} from './providerCatalog';

const INPUT = 'w-full rounded-md border border-ink-700 bg-ink-900 px-2.5 py-2 text-sm text-ink-100';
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
  const [showLocalKey, setShowLocalKey] = useState(false);
  const [busy, setBusy] = useState<'validate' | 'local' | null>(null);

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

  async function onTestLocal() {
    setBusy('local');
    try {
      const res = await fetch('/api/local-model/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseUrl: provider.localBaseUrl ?? '', apiKey: provider.localApiKey ?? '' }),
      });
      const data = (await res.json()) as { ok: boolean; models?: string[]; error?: string };
      setProviderCheck('local', {
        ok: data.ok,
        error: data.ok ? `${data.models?.length ?? 0} model(s) listed` : data.error ?? 'Connection failed',
        checkedAt: Date.now(),
      });
    } catch (err) {
      setProviderCheck('local', { ok: false, error: errorText(err), checkedAt: Date.now() });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-6">
      <section aria-labelledby="provider-list-heading" className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <h3 id="provider-list-heading" className="text-base font-medium text-ink-100">Provider</h3>
          <input
            type="search"
            aria-label="Search providers"
            placeholder="Search providers"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="w-full max-w-60 rounded-md border border-ink-700 bg-ink-900 px-2.5 py-1.5 text-sm"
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
                    <span className="block break-all font-mono text-[13px] leading-5 text-ink-400">{p.envVar || 'Your own server'}</span>
                  </span>
                  <span className="shrink-0 text-[13px] text-ink-300">{STATUS_WORDS[s]}</span>
                </button>
              </li>
            );
          })}
          {shown.length === 0 && <li className="text-sm text-ink-400">No provider matches “{query}”.</li>}
        </ul>
        {!needle && onServer && others.length > 0 && (
          <Button icon={showOthers ? ChevronUp : ChevronDown} aria-expanded={showOthers} onClick={() => setShowOthers((value) => !value)}>
            {showOthers ? 'Show fewer' : `${others.length} more providers`}
          </Button>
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
                <option key={m} value={m}>{m}</option>
              ))}
            </select>
            <p className={HELP}>Listed from the most to the least capable. Pick a lower one if your account lacks the top model.</p>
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
            <p className={HELP}>
              Keys typed here stay in this browser tab&apos;s memory and go to the local Codoptic server with each run.
              They are not saved to disk or browser storage. Keys in .env.local are read by the server and never shown here.
            </p>
          </div>
        )}

        {isLocal && (
          <LocalModelFields
            provider={provider}
            setProvider={setProvider}
            showKey={showLocalKey}
            onToggleKey={() => setShowLocalKey((v) => !v)}
            busy={busy === 'local'}
            disabled={busy !== null}
            onTest={onTestLocal}
            check={check}
            checkedWhen={checkedWhen}
          />
        )}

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

function KeyNote({ status, checkedWhen, error, ok }: { status: ProviderStatus; checkedWhen: string; error?: string; ok: boolean }) {
  if (ok) return <p className="mt-1 text-[13px] text-accent-cool" role="status">Provider accepted the key · checked at {checkedWhen}</p>;
  if (error) return <p className="mt-1 break-words text-[13px] text-danger" role="status">Not ready at {checkedWhen}: {error}</p>;
  if (status === 'key-set') return <p className="mt-1 text-[13px] text-accent-cool">The key in .env.local is used.</p>;
  if (status === 'needs-key') return <p className="mt-1 text-[13px] text-warn">There is no key in .env.local, so type one here.</p>;
  return null;
}

function LocalModelFields({
  provider,
  setProvider,
  showKey,
  onToggleKey,
  busy,
  disabled,
  onTest,
  check,
  checkedWhen,
}: {
  provider: ProviderConfig;
  setProvider: (cfg: Partial<ProviderConfig>) => void;
  showKey: boolean;
  onToggleKey: () => void;
  busy: boolean;
  disabled: boolean;
  onTest: () => void;
  check: ProviderCheck | undefined;
  checkedWhen: string;
}) {
  return (
    <div className="space-y-4">
      <p className="rounded-md border border-accent-cool/40 bg-accent-cool/10 px-3 py-2 text-[13px] text-accent-cool">
        OpenAI-compatible server. Works with Ollama, LM Studio, llama.cpp and Jan.
      </p>
      <div>
        <label className={LABEL} htmlFor="local-url">Server address</label>
        <input
          id="local-url"
          value={provider.localBaseUrl ?? 'http://localhost:11434/v1'}
          onChange={(e) => setProvider({ localBaseUrl: e.target.value })}
          placeholder="http://localhost:11434/v1"
          className={INPUT}
          autoComplete="off"
        />
      </div>
      <div>
        <label className={LABEL} htmlFor="local-model">Model name</label>
        <input
          id="local-model"
          value={provider.localModelName ?? ''}
          onChange={(e) => setProvider({ localModelName: e.target.value })}
          placeholder="llama3.2"
          className={INPUT}
          autoComplete="off"
        />
        <p className={HELP}>For example llama3.2, mistral, codestral or phi3.</p>
      </div>
      <div>
        <label className={LABEL} htmlFor="local-key">API key (optional)</label>
        <div className="flex items-center gap-2">
          <input
            id="local-key"
            type={showKey ? 'text' : 'password'}
            value={provider.localApiKey ?? ''}
            onChange={(e) => setProvider({ localApiKey: e.target.value })}
            placeholder="Leave blank if the server needs none"
            className={INPUT}
            autoComplete="off"
          />
          <IconButton icon={showKey ? EyeOff : Eye} label={showKey ? 'Hide key' : 'Show key'} pressed={showKey} onClick={onToggleKey} />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className={LABEL} htmlFor="local-context">Context length</label>
          <input
            id="local-context"
            type="number"
            value={provider.localContextLength ?? 4096}
            onChange={(e) => setProvider({ localContextLength: Number(e.target.value) })}
            min={256}
            step={256}
            className={INPUT}
          />
        </div>
        <div>
          <label className={LABEL} htmlFor="local-temp">Temperature</label>
          <input
            id="local-temp"
            type="number"
            value={provider.localTemperature ?? 0.7}
            onChange={(e) => setProvider({ localTemperature: Number(e.target.value) })}
            min={0}
            max={2}
            step={0.1}
            className={INPUT}
          />
        </div>
      </div>
      <div className="flex items-center gap-2">
        <IconButton
          icon={Wifi}
          label="Test local server"
          tone="go"
          busy={busy}
          disabled={disabled || !provider.localBaseUrl}
          onClick={onTest}
        />
        {check && (
          <span role="status" className={`text-[13px] ${check.ok ? 'text-accent-cool' : 'text-danger'}`}>
            {check.ok ? `Connected at ${checkedWhen}: ${check.error}` : `Not reachable at ${checkedWhen}: ${check.error}`}
          </span>
        )}
      </div>
      <p className={HELP}>The server address and model name are remembered in this browser. The API key is not.</p>
    </div>
  );
}
