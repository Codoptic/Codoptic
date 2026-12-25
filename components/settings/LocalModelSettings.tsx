'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy, Eye, EyeOff, RefreshCw, Wifi } from 'lucide-react';
import { Button, IconButton, Switch } from '@/components/ui';
import { useDiagramStore } from '@/lib/state/store';
import {
  DEFAULT_LOCAL_BASE_URL,
  RUNTIMES,
  openAiBaseUrl,
  startCommand,
  type DetectedRuntime,
  type LocalModel,
  type RuntimeId,
} from '@/lib/local-models/runtimes';
import type { FitResult } from '@/lib/local-models/fit';

const INPUT = 'w-full rounded-md border border-ink-700 bg-ink-900 px-2.5 py-2 text-sm text-ink-100';
const LABEL = 'mb-1 block text-[13px] text-ink-300';
const HELP = 'mt-1 text-[13px] leading-5 text-ink-400';
const BADGE = 'shrink-0 rounded border px-1.5 py-0.5 text-[12px] leading-4';
/** Below this the agent's instructions, tools and one file do not fit together. */
const SMALL_WINDOW = 16_000;

async function post<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return (await res.json()) as T;
}

const sameServer = (a: string, b: string) => openAiBaseUrl(a).replace('//127.0.0.1', '//localhost') === openAiBaseUrl(b).replace('//127.0.0.1', '//localhost');

export function tokensLabel(tokens: number): string {
  return tokens >= 1_000_000 ? `${+(tokens / 1_048_576).toFixed(1)}M` : `${Math.round(tokens / 1024)}k`;
}

/** The model to start with: one already in memory that calls tools, then any that calls tools. */
export function preferredModel(models: LocalModel[]): LocalModel | undefined {
  return models.find((m) => m.loaded && m.tools !== false) ?? models.find((m) => m.tools !== false) ?? models[0];
}

export function LocalModelSettings() {
  const provider = useDiagramStore((s) => s.provider);
  const setProvider = useDiagramStore((s) => s.setProvider);
  const setProviderCheck = useDiagramStore((s) => s.setProviderCheck);
  const address = provider.localBaseUrl ?? DEFAULT_LOCAL_BASE_URL;
  const model = provider.localModelName ?? '';

  const [servers, setServers] = useState<DetectedRuntime[]>([]);
  const [current, setCurrent] = useState<DetectedRuntime | null>(null);
  const [scanning, setScanning] = useState(true);
  const [connecting, setConnecting] = useState(false);
  const [problem, setProblem] = useState('');
  const [showKey, setShowKey] = useState(false);
  const scanned = useRef(false);

  const choose = useCallback(
    (server: DetectedRuntime) => {
      setCurrent(server);
      setProblem('');
      const chosen = useDiagramStore.getState().provider.localModelName ?? '';
      const next = server.models.some((m) => m.id === chosen) ? chosen : (preferredModel(server.models)?.id ?? chosen);
      setProvider({ localBaseUrl: server.baseUrl, localModelName: next });
      setProviderCheck('local', { ok: true, checkedAt: Date.now() });
    },
    [setProvider, setProviderCheck],
  );

  const scan = useCallback(async () => {
    setScanning(true);
    setProblem('');
    try {
      const typed = useDiagramStore.getState().provider.localBaseUrl ?? '';
      const data = await post<{ ok: boolean; servers?: DetectedRuntime[] }>('/api/local-model/detect', { baseUrl: typed });
      const found = data.servers ?? [];
      setServers(found);
      const mine = found.find((s) => sameServer(s.baseUrl, typed || DEFAULT_LOCAL_BASE_URL));
      // An address the person typed is kept even when another server answers; only an untouched one moves.
      const pick = mine ?? (typed ? undefined : found[0]);
      if (pick) choose(pick);
      else setCurrent(null);
    } catch {
      setProblem('Codoptic could not look for local servers.');
    } finally {
      setScanning(false);
    }
  }, [choose]);

  useEffect(() => {
    if (scanned.current) return;
    scanned.current = true;
    void scan();
  }, [scan]);

  async function connect() {
    setConnecting(true);
    setProblem('');
    try {
      const data = await post<{ ok: boolean; server?: DetectedRuntime; error?: string }>('/api/local-model/test', {
        baseUrl: address,
        apiKey: provider.localApiKey ?? '',
      });
      if (data.ok && data.server) choose(data.server);
      else {
        setCurrent(null);
        setProblem(data.error ?? 'Connection failed.');
        setProviderCheck('local', { ok: false, error: data.error ?? 'Connection failed.', checkedAt: Date.now() });
      }
    } catch {
      setProblem('Codoptic could not reach its own server to test this address.');
    } finally {
      setConnecting(false);
    }
  }

  const connected = current && sameServer(current.baseUrl, address) ? current : null;
  const selected = connected?.models.find((m) => m.id === model);
  const window = provider.localContextWindow ?? (connected?.runtime === 'ollama' ? undefined : selected?.contextWindow);

  return (
    <div className="space-y-5">
      <div>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-sm font-medium text-ink-100">Servers found</h4>
          <Button icon={RefreshCw} onClick={scan} disabled={scanning}>{scanning ? 'Looking…' : 'Scan again'}</Button>
        </div>
        {servers.length > 0 ? (
          <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {servers.map((server) => {
              const on = sameServer(server.baseUrl, address);
              return (
                <li key={server.baseUrl}>
                  <button
                    type="button"
                    aria-pressed={on}
                    onClick={() => choose(server)}
                    className={`ui-target flex min-h-11 w-full items-center gap-3 rounded-lg border px-3 py-2 text-left transition-colors ${
                      on ? 'border-accent/60 bg-accent/10' : 'border-ink-700 bg-ink-900 hover:bg-ink-800'
                    }`}
                  >
                    <span className="h-2 w-2 shrink-0 rounded-full bg-accent-cool" aria-hidden />
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm text-ink-100">{server.label}{server.version ? ` ${server.version}` : ''}</span>
                      <span className="block break-all font-mono text-[13px] leading-5 text-ink-400">{server.baseUrl}</span>
                    </span>
                    <span className="shrink-0 text-[13px] text-ink-300">{server.models.length} model{server.models.length === 1 ? '' : 's'}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-[13px] leading-5 text-ink-400" role="status">
            {scanning ? 'Checking the usual ports on this computer…' : 'No model server is running on a usual port. Start one with a command below, then scan again.'}
          </p>
        )}
      </div>

      <div>
        <label className={LABEL} htmlFor="local-url">Server address</label>
        <div className="flex items-center gap-2">
          <input
            id="local-url"
            value={address}
            onChange={(e) => setProvider({ localBaseUrl: e.target.value })}
            placeholder={DEFAULT_LOCAL_BASE_URL}
            className={INPUT}
            autoComplete="off"
          />
          <IconButton icon={Wifi} label="Test local server" tone="go" busy={connecting} disabled={connecting || !address.trim()} onClick={connect} />
        </div>
        {problem && <p className="mt-1 break-words text-[13px] text-danger" role="status">{problem}</p>}
        {connected && <p className="mt-1 text-[13px] text-accent-cool" role="status">Connected to {connected.label}.</p>}
        <p className={HELP}>This computer or one on your private network. Keyless addresses elsewhere are refused.</p>
      </div>

      <div>
        <label className={LABEL} htmlFor="local-model">Model name</label>
        <input
          id="local-model"
          value={model}
          onChange={(e) => setProvider({ localModelName: e.target.value })}
          placeholder="Pick one below, or type its name"
          className={INPUT}
          autoComplete="off"
        />
        {connected && connected.models.length > 0 && (
          <ul className="mt-2 max-h-64 space-y-1 overflow-y-auto" aria-label={`Models on ${connected.label}`}>
            {connected.models.map((m) => (
              <li key={m.id}>
                <button
                  type="button"
                  aria-pressed={m.id === model}
                  onClick={() => setProvider({ localModelName: m.id })}
                  className={`ui-target flex min-h-11 w-full flex-wrap items-center gap-2 rounded-md border px-3 py-1.5 text-left ${
                    m.id === model ? 'border-accent/60 bg-accent/10' : 'border-ink-700 bg-ink-900 hover:bg-ink-800'
                  }`}
                >
                  <span className="min-w-0 flex-1 break-all font-mono text-[13px] text-ink-100">{m.id}</span>
                  <ModelBadges model={m} />
                </button>
              </li>
            ))}
          </ul>
        )}
        {connected && connected.models.length === 0 && <p className={HELP}>This server has no models yet. See the suggestions below.</p>}
        {selected?.tools === false && (
          <p className="mt-1 text-[13px] text-warn">This model cannot call tools. The agent will be slow and unreliable with it.</p>
        )}
        {window !== undefined && window < SMALL_WINDOW && (
          <p className="mt-1 text-[13px] text-warn">A {tokensLabel(window)} context is too small for the agent. Start the server with at least 32k.</p>
        )}
      </div>

      <Suggestions key={connected?.runtime ?? 'ollama'} runtime={connected?.runtime ?? 'ollama'} onUse={(id) => setProvider({ localModelName: id })} />

      <details className="rounded-md border border-ink-700 bg-ink-900/60 px-3 py-2">
        <summary className="cursor-pointer text-sm text-ink-200">How to start a server</summary>
        <ul className="mt-3 space-y-3">
          {RUNTIMES.map((r) => (
            <li key={r.id}>
              <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm text-ink-100">{r.label}</span>
                <button type="button" className="ui-target text-[13px] text-accent underline" onClick={() => setProvider({ localBaseUrl: r.baseUrl })}>
                  Use its address
                </button>
              </div>
              <Command text={startCommand(r.id, model)} />
              <p className={HELP}>{r.note}</p>
            </li>
          ))}
        </ul>
      </details>

      <details className="rounded-md border border-ink-700 bg-ink-900/60 px-3 py-2">
        <summary className="cursor-pointer text-sm text-ink-200">Advanced options</summary>
        <div className="mt-3 space-y-3">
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
              <IconButton icon={showKey ? EyeOff : Eye} label={showKey ? 'Hide key' : 'Show key'} pressed={showKey} onClick={() => setShowKey((v) => !v)} />
            </div>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className={LABEL} htmlFor="local-context">Context window (tokens)</label>
              <input
                id="local-context"
                type="number"
                value={provider.localContextWindow ?? ''}
                onChange={(e) => setProvider({ localContextWindow: e.target.value ? Number(e.target.value) : undefined })}
                onBlur={(e) => {
                  const typed = Number(e.target.value);
                  if (e.target.value && typed < 2048) setProvider({ localContextWindow: 2048 });
                }}
                placeholder="Automatic"
                min={2048}
                step={1024}
                className={INPUT}
              />
            </div>
            <div>
              <label className={LABEL} htmlFor="local-temp">Temperature</label>
              <input
                id="local-temp"
                type="number"
                value={provider.localTemperature ?? ''}
                onChange={(e) => setProvider({ localTemperature: e.target.value === '' ? undefined : Math.min(2, Math.max(0, Number(e.target.value))) })}
                placeholder="Server default"
                min={0}
                max={2}
                step={0.1}
                className={INPUT}
              />
            </div>
          </div>
          <Switch
            label="Let the model think before answering"
            hint="Slower. Turn off only for a model that supports it; some write their reasoning into the answer instead."
            checked={provider.localThinking ?? true}
            onChange={(value) => setProvider({ localThinking: value })}
          />
          <p className={HELP}>
            Automatic asks Ollama for 16k to 64k by this computer&apos;s memory, and reads the size from other servers. A window set
            here is applied to Ollama; other servers set theirs when they start.
          </p>
        </div>
      </details>
      <p className={HELP}>The server address, model name, context window, temperature and thinking switch are remembered in this browser. The API key is not.</p>
    </div>
  );
}

function ModelBadges({ model }: { model: LocalModel }) {
  const size = model.sizeBytes ? `${(model.sizeBytes / 1024 ** 3).toFixed(1)} GB` : '';
  const context = model.contextWindow ?? model.maxContext;
  return (
    <>
      {model.tools === true && <span className={`${BADGE} border-accent-cool/50 text-accent-cool`}>Tools</span>}
      {model.tools === false && <span className={`${BADGE} border-warn/50 text-warn`}>No tools</span>}
      {model.vision && <span className={`${BADGE} border-ink-700 text-ink-300`}>Vision</span>}
      {model.loaded && <span className={`${BADGE} border-ink-700 text-ink-300`}>In memory</span>}
      {context ? <span className={`${BADGE} border-ink-700 text-ink-400`}>{model.contextWindow ? '' : 'up to '}{tokensLabel(context)} context</span> : null}
      {size && <span className="shrink-0 text-[13px] text-ink-400">{size}</span>}
    </>
  );
}

function Command({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2 rounded-md border border-ink-700 bg-ink-950 px-2 py-1">
      <code className="min-w-0 flex-1 break-all font-mono text-[13px] leading-5 text-ink-200">{text}</code>
      <IconButton
        icon={copied ? Check : Copy}
        label={copied ? 'Copied' : 'Copy command'}
        onClick={() => {
          void navigator.clipboard?.writeText(text).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          });
        }}
      />
    </div>
  );
}

function Suggestions({ runtime, onUse }: { runtime: RuntimeId; onUse: (modelId: string) => void }) {
  const [result, setResult] = useState<FitResult | null>(null);
  const [loading, setLoading] = useState(false);

  async function load() {
    setLoading(true);
    try {
      setResult(await post<FitResult>('/api/local-model/fit', { runtime }));
    } catch {
      setResult({ ok: false, missing: false, error: 'Codoptic could not ask for suggestions.' });
    } finally {
      setLoading(false);
    }
  }

  return (
    <details
      className="rounded-md border border-ink-700 bg-ink-900/60 px-3 py-2"
      onToggle={(e) => {
        if (e.currentTarget.open && !result && !loading) void load();
      }}
    >
      <summary className="cursor-pointer text-sm text-ink-200">Coding models that fit this computer</summary>
      <div className="mt-3 space-y-3">
        {loading && <p className={HELP} role="status">Asking llmfit…</p>}
        {result && !result.ok && (
          <>
            <p className="text-[13px] text-warn" role="status">{result.error}</p>
            {result.missing && <Command text="brew install llmfit || curl -fsSL https://llmfit.axjns.dev/install.sh | sh" />}
            <Button icon={RefreshCw} onClick={load}>Try again</Button>
          </>
        )}
        {result?.ok && (
          <>
            <p className={HELP}>
              For {result.machine.name}{result.machine.memoryGb ? `, ${Math.round(result.machine.memoryGb)} GB memory` : ''}. Ranked by llmfit among models that call tools;
              speeds are its estimates.
            </p>
            {result.models.length === 0 && <p className={HELP}>llmfit found no tool-calling coding model in a format this server takes.</p>}
            <ul className="space-y-2">
              {result.models.map((m) => (
                <li key={m.name} className="rounded-md border border-ink-700 bg-ink-850 p-2">
                  <div className="mb-1 flex flex-wrap items-center gap-2">
                    <span className="min-w-0 flex-1 break-all text-sm text-ink-100">{m.name}</span>
                    <span className={`${BADGE} ${m.fit === 'Perfect' ? 'border-accent-cool/50 text-accent-cool' : 'border-ink-700 text-ink-300'}`}>{m.fit} fit</span>
                    <button type="button" className="ui-target text-[13px] text-accent underline" onClick={() => onUse(m.modelId)}>
                      Use
                    </button>
                  </div>
                  <p className="mb-1 text-[13px] text-ink-400">
                    {[m.installed && 'Downloaded', m.parameters, m.memoryGb && `needs ${Math.round(m.memoryGb)} GB`, m.speedTps && `about ${Math.round(m.speedTps)} tokens/s`]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                  <Command text={m.command} />
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </details>
  );
}
