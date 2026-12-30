'use client';

import { useEffect, useState } from 'react';
import { Button, ErrorLine } from '@/components/ui';
import { fetchWithTimeout } from '@/lib/code-space/client/fetchWithTimeout';

interface Route {
  id: string;
  label: string;
  tier: 'local' | 'free' | 'paid';
  ready: boolean;
  note: string;
  price: string;
}

interface LocalSetup {
  model: { label: string; licence: string; runtimeLicence: string; repo: string };
  downloadSize: string;
  steps: Array<{ id: string; label: string }>;
  status: 'idle' | 'running' | 'done' | 'failed';
  error: string | null;
  setUp: boolean;
}

interface View {
  now: { ready: boolean; text: string | null; firstStep: string | null };
  routes: Route[];
  localEndpoint: string;
  monthlyPaidCapUsd: number | null;
  spentThisMonthUsd: number;
}

interface TestPlan {
  ready: boolean;
  message: string;
  needsApproval?: boolean;
  price?: number | null;
}

async function call<T>(url: string, body?: unknown): Promise<{ ok: boolean; data: T & { error?: string } }> {
  const response = await fetchWithTimeout(url, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { ok: response.ok, data: (await response.json().catch(() => ({}))) as T & { error?: string } };
}

const TIER_WORD: Record<Route['tier'], string> = { local: 'On this Mac', free: 'Free', paid: 'Paid' };

/** Pictures: which picture models are ready and why the others are not, the local runner, the monthly cap, and a test. */
export function PicturesSettings() {
  const [view, setView] = useState<View | null>(null);
  const [endpoint, setEndpoint] = useState('');
  const [cap, setCap] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [plan, setPlan] = useState<TestPlan | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<string | null>(null);
  const [setup, setSetup] = useState<LocalSetup | null>(null);
  const [setupNote, setSetupNote] = useState<string | null>(null);
  const [settingUp, setSettingUp] = useState(false);

  const readSetup = async () => {
    const res = await fetchWithTimeout('/api/pictures/setup');
    const body = (await res.json()) as LocalSetup & { error?: { message?: string } };
    if (!res.ok) setSetupNote(body.error?.message ?? 'Could not read the set up.');
    else setSetup(body);
  };
  const startSetup = async () => {
    setSettingUp(true);
    setSetupNote(null);
    const res = await fetchWithTimeout('/api/pictures/setup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ approve: true }) });
    const body = (await res.json()) as { started?: boolean; error?: { message?: string } };
    setSettingUp(false);
    if (!res.ok) setSetupNote(body.error?.message ?? 'The set up did not start.');
    else setSetupNote(body.started ? 'Set up has started. It can take a long time. Press Check again to see where it is.' : 'A set up is already running.');
  };

  const load = () =>
    fetchWithTimeout('/api/pictures/settings')
      .then((r) => r.json() as Promise<View>)
      .then((v) => {
        setView(v);
        setEndpoint(v.localEndpoint);
        setCap(v.monthlyPaidCapUsd === null ? '' : String(v.monthlyPaidCapUsd));
      })
      .catch(() => setError('Could not load the picture settings.'));

  useEffect(() => {
    void load();
  }, []);

  const save = async () => {
    setError(null);
    setSaved(false);
    const capValue = cap.trim() === '' ? null : Number(cap);
    if (capValue !== null && (!Number.isFinite(capValue) || capValue <= 0)) {
      setError('The monthly cap must be a dollar amount above 0, or empty for no cap.');
      return;
    }
    const { ok, data } = await call<View>('/api/pictures/settings', { localEndpoint: endpoint.trim(), monthlyPaidCapUsd: capValue });
    if (!ok) return setError(data.error ?? 'The settings could not be saved.');
    setView(data);
    setSaved(true);
  };

  const askTest = async () => {
    setTestResult(null);
    const { data } = await call<TestPlan>('/api/pictures/test', {});
    setPlan(data);
  };

  const runTest = async () => {
    if (!plan) return;
    setTesting(true);
    const { ok, data } = await call<{ ok: boolean; message: string }>('/api/pictures/test', { approve: true, approvedMaxUsd: plan.price ?? null });
    setTesting(false);
    setPlan(null);
    setTestResult(ok && data.ok ? data.message : data.error ?? data.message ?? 'The test picture did not work.');
    void load();
  };

  if (!view) return <p className="text-sm text-neutral-500">{error ?? 'Loading pictures…'}</p>;

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <section aria-label="What happens now" className="flex min-w-0 flex-col gap-2 rounded-md border border-neutral-200 p-3 dark:border-neutral-800">
        {view.now.text && <p className="text-sm font-medium">{view.now.text}</p>}
        {view.now.firstStep && (
          <p className="text-sm">
            {view.now.firstStep} <a href="#models" className="underline">Open Models and keys</a>
          </p>
        )}
      </section>
      <section className="flex min-w-0 flex-col gap-2">
        <h2 className="text-base font-medium">Picture models</h2>
        <p className="text-sm text-neutral-500">Codoptic uses the first ready model in this order: on this Mac, then free, then paid. Paid ones ask you each time, with the price.</p>
        <ul className="flex flex-col gap-2">
          {view.routes.map((route) => (
            <li key={route.id} className="flex min-w-0 flex-col gap-0.5 rounded-md border border-neutral-200 p-3 dark:border-neutral-800">
              <span className="break-words text-sm font-medium">{route.label}</span>
              <span className="text-xs text-neutral-500">
                {TIER_WORD[route.tier]} · {route.ready ? 'Ready' : 'Not ready'} · {route.price}
              </span>
              <span className="break-words text-xs text-neutral-500">{route.note}</span>
            </li>
          ))}
        </ul>
      </section>

      <section aria-label="Set up on this Mac" className="flex min-w-0 flex-col gap-2">
        <h2 className="text-base font-medium">Set up on this Mac</h2>
        <p className="text-xs text-neutral-500">Installs Z-Image Turbo for pictures on this Mac. Nothing is installed or downloaded until you say yes here.</p>
        {!setup && <Button onClick={() => void readSetup()}>Show what set up does</Button>}
        {setup && (
          <div className="flex flex-col gap-2 text-sm">
            <p>{setup.setUp ? 'Set up is done on this Mac.' : `${setup.model.label}: licence ${setup.model.licence}. Runtime mflux: licence ${setup.model.runtimeLicence}. Download ${setup.downloadSize}.`}</p>
            {!setup.setUp && (
              <>
                <ol className="list-decimal pl-5 text-xs text-neutral-500">
                  {setup.steps.map((step) => <li key={step.id}>{step.label}</li>)}
                </ol>
                <p className="text-xs text-neutral-500">The picture program must also be running at the local runner address above. Set up does not start it.</p>
                <Button onClick={() => void startSetup()} disabled={settingUp}>{settingUp ? 'Starting…' : 'Yes, download and set up'}</Button>
              </>
            )}
            {setup.status === 'failed' && setup.error && <p role="alert" className="text-xs text-red-600">{setup.error}</p>}
            <Button onClick={() => void readSetup()}>Check again</Button>
          </div>
        )}
        {setupNote && <p role="status" className="text-xs text-neutral-500">{setupNote}</p>}
      </section>
      <section className="flex min-w-0 flex-col gap-2">
        <label htmlFor="pictures-endpoint" className="text-sm font-medium">Local picture runner address</label>
        <p className="text-xs text-neutral-500">The address of a picture program already running on this Mac, such as http://127.0.0.1:8190. It must be on this Mac.</p>
        <input id="pictures-endpoint" className="w-full min-w-0 rounded-md border border-neutral-300 px-3 py-2 text-sm dark:border-neutral-700" value={endpoint} onChange={(e) => setEndpoint(e.target.value)} placeholder="http://127.0.0.1:8190" />
      </section>

      <section className="flex min-w-0 flex-col gap-2">
        <label htmlFor="pictures-cap" className="text-sm font-medium">Monthly cap for paid pictures (USD)</label>
        <p className="text-xs text-neutral-500">Paid pictures stop once this month&apos;s total would pass this amount. Leave empty for no cap. A model with no known price cannot run under a cap.</p>
        <input id="pictures-cap" inputMode="decimal" className="w-full min-w-0 rounded-md border border-neutral-300 px-3 py-2 text-sm dark:border-neutral-700" value={cap} onChange={(e) => setCap(e.target.value)} placeholder="No cap" />
        <p className="text-xs text-neutral-500">Spent this month: ${view.spentThisMonthUsd.toFixed(2)}</p>
      </section>

      <div className="flex flex-col gap-2">
        <Button onClick={save}>Save picture settings</Button>
        {saved && <p className="text-xs text-neutral-500">Saved.</p>}
        {error && <ErrorLine message={error} />}
      </div>

      <section className="flex min-w-0 flex-col gap-2">
        <h2 className="text-base font-medium">Test</h2>
        <p className="text-xs text-neutral-500">Makes one small picture with the best ready model. It says what it will cost before it runs.</p>
        {!plan && <Button onClick={askTest}>Make a test picture</Button>}
        {plan && (
          <div className="flex flex-col gap-2 rounded-md border border-neutral-200 p-3 dark:border-neutral-800">
            <p className="break-words text-sm">{plan.message}</p>
            {plan.ready && <Button onClick={runTest} disabled={testing}>{testing ? 'Making it…' : plan.needsApproval ? 'Approve and make it' : 'Make it'}</Button>}
            <Button onClick={() => setPlan(null)}>Cancel</Button>
          </div>
        )}
        {testResult && <p className="break-words text-sm">{testResult}</p>}
      </section>
    </div>
  );
}
