'use client';

import { useCallback, useEffect, useState } from 'react';
import { Button, ErrorLine, Segmented } from '@/components/ui';
import { fetchWithTimeout } from '@/lib/code-space/client/fetchWithTimeout';
import type { SpeechEngine, SpeechSettings as Settings } from '@/lib/speech/settings';
import type { FoundModel, ModelScan } from '@/lib/speech/discover';
import type { SetupStep, SetupStatus } from '@/lib/speech/setupJob';

type Backend = 'mlx' | 'faster-whisper';

interface SetupReply {
  status: SetupStatus;
  steps: SetupStep[];
  error: string | null;
  log: string[];
  setUp: boolean;
  backend: Backend;
  venv: string;
  plan: null | {
    steps: { id: string; label: string; argv: string[] }[];
    hasUsableModel: boolean;
    smallModel: { repo: string; approxSize: string } | null;
    pythonProblem: string | null;
  };
}

const ENGINES: ReadonlyArray<{ id: SpeechEngine; label: string }> = [
  { id: 'cloud', label: 'Cloud' },
  { id: 'mac', label: 'On this Mac' },
];

const size = (bytes: number) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : bytes >= 1e6 ? `${Math.round(bytes / 1e6)} MB` : 'under 1 MB');

async function call<T>(url: string, init?: RequestInit): Promise<{ ok: boolean; body: T & { error?: string } }> {
  const response = await fetchWithTimeout(url, { ...init, headers: init?.body ? { 'Content-Type': 'application/json' } : undefined });
  return { ok: response.ok, body: ((await response.json().catch(() => ({}))) as T & { error?: string }) };
}

/** Speech to text: the cloud service, or a Whisper model on this Mac that Codoptic can set up for the person. */
export function SpeechSettings() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [setup, setSetup] = useState<SetupReply | null>(null);
  const [scan, setScan] = useState<ModelScan | null>(null);
  const [folder, setFolder] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [download, setDownload] = useState(true);

  const loadSetup = useCallback(async () => {
    const { ok, body } = await call<SetupReply>('/api/speech/setup');
    if (ok) setSetup(body);
  }, []);

  useEffect(() => {
    let alive = true;
    call<Settings>('/api/speech/settings').then(({ ok, body }) => {
      if (!alive) return;
      if (ok) setSettings(body);
      else setError('Could not read this setting. Check that Codoptic is running.');
    });
    call<SetupReply>('/api/speech/setup').then(({ ok, body }) => {
      if (alive && ok) setSetup(body);
    });
    return () => {
      alive = false;
    };
  }, []);

  // While Set up runs, progress is read every second or so; it stops when the run ends.
  useEffect(() => {
    if (setup?.status !== 'running') return;
    const timer = setInterval(() => void loadSetup(), 1500);
    return () => clearInterval(timer);
  }, [setup?.status, loadSetup]);

  const choose = async (engine: SpeechEngine) => {
    if (!settings || engine === settings.engine) return;
    const before = settings;
    setSettings({ ...settings, engine });
    const { ok, body } = await call<Settings>('/api/speech/settings', { method: 'POST', body: JSON.stringify({ engine }) });
    if (ok) setSettings(body);
    else {
      setSettings(before);
      setError('Could not save this setting. Try again.');
    }
  };

  const chooseModel = async (model: FoundModel) => {
    setBusy(model.path);
    setError(null);
    const { ok, body } = await call<Settings & { error?: string }>('/api/speech/settings', { method: 'POST', body: JSON.stringify({ model: model.path }) });
    setBusy(null);
    if (ok) setSettings(body);
    else setError(body.error ?? 'Could not save this model. Try again.');
  };

  const findModels = async () => {
    setBusy('find');
    setError(null);
    const { ok, body } = await call<ModelScan & { error?: string }>('/api/speech/find', { method: 'POST', body: JSON.stringify({ folder: folder.trim() || undefined }) });
    setBusy(null);
    if (ok) setScan(body);
    else setError(body.error ?? 'Could not look for models. Try again.');
  };

  const startSetup = async (resume: boolean) => {
    setBusy('setup');
    setError(null);
    const { ok, body } = await call<SetupReply & { error?: string }>('/api/speech/setup', { method: 'POST', body: JSON.stringify({ download, resume }) });
    setBusy(null);
    if (!ok) setError(body.error ?? 'Set up could not start. Try again.');
    await loadSetup();
  };

  const engine = settings?.engine ?? 'cloud';
  const noUsableModel = scan ? scan.usable.length === 0 : setup?.plan?.hasUsableModel === false;
  const running = setup?.status === 'running';
  const failed = setup?.status === 'failed';

  return (
    <div className="space-y-5">
      {settings ? (
        <Segmented label="Where speech is turned into words" value={engine} options={ENGINES} onChange={(id) => void choose(id)} />
      ) : (
        !error && <p className="text-[13px] leading-5 text-ink-400">Reading the setting.</p>
      )}
      <p className="text-[13px] leading-5 text-ink-400">
        {engine === 'mac'
          ? 'Recordings stay on this Mac. Nothing is sent to a cloud service, even when a recording fails. Talk mode and the phone use the same setting.'
          : 'Recordings go to the cloud speech service, as before.'}
      </p>

      {engine === 'mac' && (
        <>
          <section aria-labelledby="speech-set-up" className="space-y-3 rounded-md border border-ink-700 bg-ink-900 p-4">
            <h3 id="speech-set-up" className="text-sm font-medium text-ink-100">Set up on this Mac</h3>
            {setup && (
              <p className="text-[13px] leading-5 text-ink-300" role="status">
                {setup.setUp ? `Ready. This Mac has the speech runtime for ${setup.backend === 'mlx' ? 'MLX models' : 'faster-whisper models'}.` : 'Not set up yet.'}
              </p>
            )}
            {setup?.plan && !running && (
              <>
                <p className="text-[13px] leading-5 text-ink-400">Set up makes a Python environment in {setup.venv}, and then:</p>
                <ul className="list-disc space-y-1 pl-5 text-[13px] leading-5 text-ink-300">
                  {setup.plan.steps.map((step) => (
                    <li key={step.id}>{step.label}</li>
                  ))}
                </ul>
                {setup.plan.hasUsableModel ? (
                  <p className="text-[13px] leading-5 text-ink-400">A model was found on this Mac, so nothing else is downloaded.</p>
                ) : setup.plan.smallModel ? (
                  <label className="flex min-h-11 items-center gap-2 text-[13px] text-ink-200">
                    <input type="checkbox" checked={download} onChange={(event) => setDownload(event.target.checked)} />
                    Also download the small model ({setup.plan.smallModel.approxSize}), since no model was found
                  </label>
                ) : null}
                {setup.plan.pythonProblem && <p className="text-[13px] leading-5 text-warn">{setup.plan.pythonProblem}</p>}
                <details className="text-[13px] text-ink-400">
                  <summary className="cursor-pointer py-1">The exact commands</summary>
                  <pre className="mt-1 overflow-x-auto whitespace-pre-wrap rounded bg-ink-950 p-2 font-mono text-[12px] text-ink-300">
                    {setup.plan.steps.map((step) => step.argv.join(' ')).join('\n')}
                  </pre>
                </details>
              </>
            )}
            {setup && setup.steps.length > 0 && (
              <ol className="space-y-1 text-[13px] text-ink-300" aria-label="Set up progress">
                {setup.steps.map((step) => (
                  <li key={step.id} className="flex gap-2">
                    <span aria-hidden className="w-4 text-center">{step.status === 'done' || step.status === 'skipped' ? '✓' : step.status === 'failed' ? '✕' : step.status === 'running' ? '…' : '·'}</span>
                    <span>{step.label}</span>
                  </li>
                ))}
              </ol>
            )}
            {running && <p className="text-[13px] text-ink-400">This can take several minutes. You can leave this page open.</p>}
            {setup && setup.log.length > 0 && (failed || running) && (
              <pre className="max-h-40 overflow-y-auto whitespace-pre-wrap rounded bg-ink-950 p-2 font-mono text-[12px] text-ink-400">{setup.log.slice(-12).join('\n')}</pre>
            )}
            <ErrorLine message={setup?.error} />
            {!running && !setup?.setUp && setup?.plan && (
              <div className="flex flex-wrap gap-2">
                <Button tone="go" busy={busy === 'setup'} disabled={busy === 'setup' || Boolean(setup.plan.pythonProblem)} onClick={() => void startSetup(failed)}>
                  {failed ? 'Try again' : 'Set up'}
                </Button>
              </div>
            )}
          </section>

          <section aria-labelledby="speech-models" className="space-y-3">
            <h3 id="speech-models" className="text-sm font-medium text-ink-100">Model</h3>
            <p className="text-[13px] leading-5 text-ink-400">
              {settings?.model ? `Using ${settings.model}.` : 'No model is chosen. Codoptic uses one found on this Mac, a turbo one first, or else the small model from Set up.'}
            </p>
            <label className="block text-[13px] text-ink-300">
              Another folder to look in
              <input
                value={folder}
                onChange={(event) => setFolder(event.target.value)}
                placeholder="/Users/you/Models"
                className="mt-1 block min-h-11 w-full rounded-md border border-ink-700 bg-ink-900 px-3 text-sm text-ink-100"
              />
            </label>
            <Button tone="go" busy={busy === 'find'} disabled={busy === 'find'} onClick={() => void findModels()}>
              Find models
            </Button>
            {scan && (
              <div className="space-y-3">
                {scan.usable.length > 0 ? (
                  <ul className="space-y-2" aria-label="Models that can be used">
                    {scan.usable.map((model) => (
                      <li key={model.path} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-ink-700 p-3">
                        <div className="min-w-0">
                          <p className="truncate text-sm text-ink-100">{model.name}</p>
                          <p className="text-[12px] text-ink-400">{size(model.sizeBytes)} · {model.reason}</p>
                        </div>
                        <Button
                          tone={settings?.model === model.path ? 'good' : 'plain'}
                          busy={busy === model.path}
                          disabled={busy === model.path || settings?.model === model.path}
                          onClick={() => void chooseModel(model)}
                        >
                          {settings?.model === model.path ? 'In use' : 'Use this'}
                        </Button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-[13px] text-ink-400">No model that can be used was found.</p>
                )}
                {scan.notUsable.length > 0 && (
                  <div>
                    <p className="mb-1 text-[13px] text-ink-300">Found, but not usable here</p>
                    <ul className="space-y-1 text-[12px] text-ink-400" aria-label="Models found but not usable">
                      {scan.notUsable.map((model) => (
                        <li key={model.path}>
                          {model.name} · {size(model.sizeBytes)} · {model.reason}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {noUsableModel && <p className="text-[13px] text-ink-400">Set up can download a small model for you.</p>}
              </div>
            )}
          </section>
        </>
      )}
      <ErrorLine message={error} />
    </div>
  );
}
