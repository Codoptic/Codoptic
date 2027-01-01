'use client';

import { NoAnswer } from './NoAnswer';
import { Copy, Lock, QrCode, Smartphone, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Button, Dialog, IconButton, Switch } from '@/components/ui';
import { useAppDialogs } from '@/components/shared/useAppDialogs';
import type { RemoteStatus } from '@/lib/remote/service';

type Pairing = { link: string; qr: string; expiresAt: number };
const when = (at: number) => new Date(at).toLocaleString('en-AU', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

export function PhoneSettings() {
  const { confirm, dialogs } = useAppDialogs();
  const [view, setView] = useState<RemoteStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [known, setKnown] = useState(0);
  const [unreachable, setUnreachable] = useState(false);
  const load = useCallback(async () => {
    const answer = await fetch('/api/remote', { signal: AbortSignal.timeout(10_000) }).catch(() => null);
    if (answer?.ok) setView((await answer.json()) as RemoteStatus);
    setUnreachable(!answer?.ok);
  }, []);
  useEffect(() => void load(), [load]);
  // The tunnel takes a few seconds to connect, and a phone pairs while this is open.
  const watching = Boolean(view?.enabled && (!view.connected || pairing));
  useEffect(() => {
    if (!watching) return;
    const timer = setInterval(() => { if (!document.hidden) void load(); }, 2_000);
    return () => clearInterval(timer);
  }, [watching, load]);
  useEffect(() => {
    if (pairing && view && view.phones.length > known) setPairing(null);
  }, [pairing, view, known]);

  const send = async (body: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    const answer = await fetch('/api/remote', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
    const value = (await answer?.json().catch(() => null)) as (RemoteStatus & Partial<Pairing> & { error?: string }) | null;
    setBusy(false);
    if (!answer?.ok || !value) return void setError(value?.error ?? 'Codoptic did not answer. Try again.');
    setView(value);
    if (value.link && value.qr && value.expiresAt) {
      setKnown(value.phones.length);
      setPairing({ link: value.link, qr: value.qr, expiresAt: value.expiresAt });
    }
  };

  if (!view && unreachable) return <NoAnswer onRetry={() => void load()} />;
  if (!view) return <p className="text-sm text-ink-400">Checking…</p>;
  if (!view.configured) return <NotSetUp />;
  const state = !view.enabled ? null : view.problem ? { words: view.problem, look: 'text-danger' } : view.connected ? { words: 'Connected. Your phone can reach this Mac.', look: 'text-accent-cool' } : { words: 'Connecting to Cloudflare…', look: 'text-ink-400' };
  return (
    <div className="space-y-6">
      {dialogs}
      <Switch label="Let paired phones reach this Mac" hint="Via your Cloudflare address. Keeps the Mac awake. A closed lid still sleeps it." checked={view.enabled} disabled={busy} onChange={(next) => void send({ do: next ? 'on' : 'off' })} />
      {state && <p role="status" className={`text-[13px] leading-5 ${state.look}`}>{state.words}{view.connected && view.address && <span className="block break-all text-ink-400">{view.address}</span>}</p>}
      {error && <p role="alert" className="text-[13px] leading-5 text-danger">{error}</p>}
      {view.enabled && <Button icon={QrCode} tone="go" filled busy={busy} disabled={!view.running} onClick={() => void send({ do: 'pair' })}>Pair a phone</Button>}
      {view.phones.length > 0 && (
        <section aria-labelledby="paired" className="space-y-2">
          <div className="flex items-center justify-between">
            <h3 id="paired" className="text-sm font-medium text-ink-100">Paired phones</h3>
            <IconButton icon={Lock} label="Lock every phone now" tone="warn" disabled={busy} onClick={() => void send({ do: 'lock' })} />
          </div>
          <ul className="divide-y divide-ink-700 border-y border-ink-700">
            {view.phones.map((phone) => (
              <li key={phone.id} className="flex items-center gap-3 py-2.5">
                <Smartphone size={18} aria-hidden className="shrink-0 text-ink-400" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-ink-100">{phone.name}</p>
                  <p className="text-[13px] leading-5 text-ink-400">Unlocked {when(phone.lastSeenAt)}. Notifications {phone.notifications ? 'on' : 'off'}.</p>
                </div>
                <IconButton icon={Trash2} label={`Remove ${phone.name}`} tone="stop" disabled={busy} onClick={async () => { if (await confirm({ title: `Remove ${phone.name}?`, message: 'It is signed out at once and has to be paired again.', confirmLabel: 'Remove' })) await send({ do: 'remove', id: phone.id }); }} />
              </li>
            ))}
          </ul>
        </section>
      )}
      <ul className="list-disc space-y-1 pl-5 text-[13px] leading-5 text-ink-300">
        <li>A phone signs in with its own passkey: Face ID, a fingerprint or the screen lock. It locks after 30 minutes without use.</li>
        <li>It can start, steer and stop runs, answer questions and approve requests. Critical ones ask for the passkey again.</li>
        <li>The typed terminal, API keys and these settings can never be reached from it.</li>
        <li>What the phone shows passes through Cloudflare, which handles the encrypted connection.</li>
      </ul>
      {pairing && (
        <Dialog title="Pair a phone" description={`Works once, until ${new Date(pairing.expiresAt).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' })}.`} onClose={() => setPairing(null)} width={420} actions={<IconButton icon={Copy} label="Copy the link" tip="Copy the link" onClick={() => void navigator.clipboard.writeText(pairing.link).catch(() => setError('The link could not be copied.'))} />}>
          <p className="mb-4 text-sm leading-6">Open the link on your phone. Whoever opens it first is paired.</p>
          <div role="img" aria-label="QR code with the pairing link" className="mx-auto w-full max-w-[280px] rounded-lg bg-white p-2 [&_svg]:block [&_svg]:h-auto [&_svg]:w-full" dangerouslySetInnerHTML={{ __html: pairing.qr }} />
        </Dialog>
      )}
    </div>
  );
}

const SETUP_COMMAND = 'node scripts/remote/setup-cloudflare.mjs';

/** Phone access needs a one-time Cloudflare setup. The first sentence says so; the steps are closed until asked for. */
function NotSetUp() {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard?.writeText(SETUP_COMMAND).then(() => setCopied(true), () => setCopied(false));
  };
  return (
    <div className="space-y-3">
      <p className="text-sm leading-6 text-ink-300">Phone access is not set up on this Mac yet. It needs a Cloudflare account.</p>
      <details className="rounded-lg border border-ink-700 bg-ink-900 px-3 py-2 text-sm text-ink-200">
        <summary className="min-h-11 cursor-pointer py-2 font-medium text-ink-100">How to set it up</summary>
        <ol className="list-decimal space-y-3 pb-2 pl-5 pt-1 leading-6">
          <li>Add a Cloudflare API token and your account ID to the file <code>.env.local</code> in the Codoptic folder.</li>
          <li>
            Run this command in a terminal in the Codoptic folder:
            <span className="mt-2 flex flex-wrap items-center gap-2">
              <code className="break-all rounded bg-ink-800 px-2 py-1">{SETUP_COMMAND}</code>
              <Button onClick={copy}>{copied ? 'Copied' : 'Copy command'}</Button>
            </span>
          </li>
        </ol>
      </details>
    </div>
  );
}
