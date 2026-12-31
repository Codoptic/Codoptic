'use client';

import { useEffect, useState } from 'react';
import { SEARXNG_ADDRESS_MAX } from '@/lib/search/limits';
import type { SearchSettingsView } from '@/lib/search/store';
import { Check, CircleAlert, Download, FlaskConical, KeyRound, Play, Plus, Save, Square, Trash2, X } from 'lucide-react';
import { Button, Field, IconButton, Switch, field } from '@/components/ui';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';

type View = SearchSettingsView;
type Provider = SearchSettingsView['providers'][number]['id'];
type Result = { ok: boolean; text: string };
type Source = Provider | 'duckduckgo' | 'searxng';
type SearxState = 'docker_missing' | 'daemon_down' | 'image_missing' | 'stopped' | 'running' | 'unhealthy';
type Searx = { status?: { state: SearxState }; enabled: boolean; address: string; imageMb: number; needsDownload?: boolean };

const NAMES: Record<Provider, string> = { exa: 'Exa', tavily: 'Tavily', brave: 'Brave Search', firecrawl: 'Firecrawl' };
const STATE_WORDS = { env: 'Key in .env.local', added: 'Key added here', none: 'No key' } as const;
const SEARX_WORDS: Record<SearxState, string> = {
  docker_missing: 'Docker is not installed',
  daemon_down: 'Docker is not running',
  image_missing: 'Not downloaded yet',
  stopped: 'Stopped',
  running: 'Running on this Mac',
  unhealthy: 'Started, not answering yet',
};

async function call(url: string, init?: RequestInit): Promise<{ ok: true; value: unknown } | { ok: false; error: string }> {
  try {
    const response = await fetch(url, { ...init, headers: { 'Content-Type': 'application/json' } });
    const body = (await response.json().catch(() => null)) as { error?: string; message?: string } | null;
    if (response.ok) return { ok: true, value: body };
    return { ok: false, error: body?.error ?? 'Codoptic did not answer. Try again.' };
  } catch {
    return { ok: false, error: 'Codoptic could not be reached. Check that it is running.' };
  }
}

function Say({ result }: { result: Result | null }) {
  if (!result) return null;
  const Icon = result.ok ? Check : CircleAlert;
  return (
    <p role="status" className={`flex min-h-5 items-center gap-1.5 text-[13px] ${result.ok ? 'text-accent-cool' : 'text-danger'}`}>
      <Icon size={14} aria-hidden />
      {result.text}
    </p>
  );
}

/** Search keys and the DuckDuckGo switch. Keys are typed in once, saved here, and never shown again. */
export function SearchSettings() {
  const [view, setView] = useState<View | null>(null);
  const [searx, setSearx] = useState<Searx | null>(null);
  const [address, setAddress] = useState<string | null>(null);
  const [result, setResult] = useState<Partial<Record<Source, Result>>>({});
  const [drafts, setDrafts] = useState<Partial<Record<Provider, string>>>({});
  const [open, setOpen] = useState<Provider | null>(null);
  /** The key waiting for the person's yes before it is removed. */
  const [askRemove, setAskRemove] = useState<{ id: Provider; index: number } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let left = false;
    void call('/api/search/settings').then((read) => {
      if (left) return;
      if (read.ok) setView(read.value as View);
      else setLoadError(read.error);
    });
    void call('/api/search/searxng').then((read) => {
      if (!left && read.ok) setSearx(read.value as Searx);
    });
    return () => {
      left = true;
    };
  }, []);

  if (!view) return <p className="text-[13px] text-ink-400">{loadError ?? 'Loading…'}</p>;

  const apply = (next: View) => setView(next);
  const note = (key: Source, text: string, ok: boolean) => setResult((all) => ({ ...all, [key]: { ok, text } }));

  const addKey = async (id: Provider) => {
    const key = drafts[id]?.trim() ?? '';
    if (!key) return note(id, 'Paste the key first.', false);
    setBusy(id);
    const saved = await call('/api/search/keys', { method: 'POST', body: JSON.stringify({ provider: id, key }) });
    setBusy(null);
    // The typed key leaves the field whatever the answer, so it is never left on screen.
    setDrafts((all) => ({ ...all, [id]: '' }));
    if (!saved.ok) return note(id, saved.error, false);
    apply(saved.value as View);
    note(id, 'Key saved. It is not shown again.', true);
  };

  const removeKey = async (id: Provider, index: number) => {
    setBusy(id);
    const removed = await call('/api/search/keys', { method: 'DELETE', body: JSON.stringify({ provider: id, index }) });
    setBusy(null);
    if (!removed.ok) return note(id, removed.error, false);
    apply(removed.value as View);
    note(id, 'Key removed.', true);
  };

  /** Start, stop or download the managed SearXNG. A missing image is downloaded only after the button asks for it. */
  const searxAction = async (action: 'start' | 'stop', download = false) => {
    setBusy(download ? 'searxng-download' : 'searxng');
    const changed = await call('/api/search/searxng', { method: 'POST', body: JSON.stringify({ action, download }) });
    setBusy(null);
    if (!changed.ok) return note('searxng', changed.error, false);
    const next = changed.value as Searx;
    setSearx(next);
    if (next.needsDownload) return note('searxng', `The first start needs the SearXNG image, about ${next.imageMb} MB. Download it to continue.`, false);
    note('searxng', action === 'start' ? 'SearXNG is running.' : 'SearXNG is stopped.', true);
  };

  const saveAddress = async () => {
    setBusy('searxng');
    const saved = await call('/api/search/searxng', { method: 'PUT', body: JSON.stringify({ address: address ?? '' }) });
    setBusy(null);
    if (!saved.ok) return note('searxng', saved.error, false);
    setSearx(saved.value as Searx);
    setAddress(null);
    note('searxng', (saved.value as Searx).address ? 'Address saved.' : 'Address cleared.', true);
  };

  const setDuckDuckGo = async (on: boolean) => {
    const saved = await call('/api/search/settings', { method: 'PUT', body: JSON.stringify({ duckduckgo: on }) });
    if (!saved.ok) return note('duckduckgo', saved.error, false);
    apply(saved.value as View);
  };

  const test = async (id: Source) => {
    setBusy(id);
    const tried = await call('/api/search/test', { method: 'POST', body: JSON.stringify({ provider: id }) });
    setBusy(null);
    if (tried.ok) note(id, (tried.value as { message: string }).message, true);
    else note(id, tried.error, false);
  };

  return (
    <div className="space-y-6">
      <p className="text-[13px] leading-5 text-ink-400">
        Each search asks one service that has a key, in turn, together with SearXNG and DuckDuckGo when they are on, and merges what they find. Deep research asks them all. A key stays on this Mac and is never shown again.
      </p>

      <div>
        <ConfirmDialog
          open={askRemove !== null}
          title={`Remove key ${askRemove ? askRemove.index + 1 : ''} for ${askRemove ? NAMES[askRemove.id] : ''}?`}
          message="The key is removed from this Mac. It cannot be shown again, so you will need to type it again to use it."
          confirmLabel="Remove key"
          onCancel={() => setAskRemove(null)}
          onConfirm={() => {
            const target = askRemove!;
            setAskRemove(null);
            void removeKey(target.id, target.index);
          }}
        />
        {view.providers.map((row) => (
          <section key={row.id} aria-label={NAMES[row.id]} className="border-t border-ink-700 py-2 last:border-b">
            <div className="flex min-h-11 items-center gap-1">
              <span aria-hidden className={`mr-2 h-2 w-2 shrink-0 rounded-full ${row.state === 'none' ? 'border border-ink-500' : 'bg-accent-cool'}`} />
              <h3 className="min-w-0 flex-1 text-sm font-medium text-ink-100">
                {NAMES[row.id]} <span className="block text-[13px] font-normal text-ink-400">{STATE_WORDS[row.state]}{row.added && row.state === 'env' ? `, ${row.added} added here` : row.added > 1 ? ` (${row.added})` : ''}</span>
              </h3>
              {row.state !== 'none' && <IconButton icon={FlaskConical} busy={busy === row.id} label={`Test ${NAMES[row.id]} with one search`} disabled={busy !== null} onClick={() => void test(row.id)} />}
              <IconButton icon={open === row.id ? X : Plus} tone="go" label={open === row.id ? 'Close' : `Add a key for ${NAMES[row.id]}`} aria-expanded={open === row.id} onClick={() => setOpen(open === row.id ? null : row.id)} />
            </div>
            {Array.from({ length: row.added }, (_, index) => (
              <div key={index} className="flex min-h-11 items-center gap-2 pl-4 text-[13px] text-ink-300">
                <KeyRound size={14} aria-hidden className="shrink-0 text-ink-500" />
                <span className="flex-1">Key {index + 1}, added here</span>
                <IconButton icon={Trash2} tone="stop" label={`Remove key ${index + 1}`} disabled={busy !== null} onClick={() => setAskRemove({ id: row.id, index })} />
              </div>
            ))}
            {open === row.id && (
              <form
                className="flex items-end gap-2 pb-2 pl-4 pt-1"
                onSubmit={(event) => {
                  event.preventDefault();
                  void addKey(row.id);
                }}
              >
                <div className="min-w-0 flex-1">
                  <Field label={`${NAMES[row.id]} key`}>
                    <input type="password" autoComplete="off" autoFocus spellCheck={false} className={field} value={drafts[row.id] ?? ''} onChange={(event) => setDrafts((all) => ({ ...all, [row.id]: event.target.value }))} />
                  </Field>
                </div>
                <Button type="submit" tone="good" disabled={busy !== null} busy={busy === row.id}>Add key</Button>
              </form>
            )}
            <Say result={result[row.id] ?? null} />
          </section>
        ))}
      </div>

      <section aria-label="SearXNG" className="space-y-3 border-t border-ink-700 pt-2">
        <div className="flex min-h-11 items-center gap-1">
          <span aria-hidden className={`mr-2 h-2 w-2 shrink-0 rounded-full ${searx?.status?.state === 'running' ? 'bg-accent-cool' : 'border border-ink-500'}`} />
          <h3 className="min-w-0 flex-1 text-sm font-medium text-ink-100">
            SearXNG, your own <span className="block text-[13px] font-normal text-ink-400">{searx?.status ? SEARX_WORDS[searx.status.state] : 'Checking…'}</span>
          </h3>
          {searx?.status?.state === 'image_missing' && (
            <Button icon={Download} disabled={busy !== null} busy={busy === 'searxng-download'} onClick={() => void searxAction('start', true)}>
              Download, about {searx.imageMb} MB
            </Button>
          )}
          {searx?.status?.state === 'stopped' && (
            <IconButton icon={Play} tone="go" label="Start SearXNG" disabled={busy !== null} busy={busy === 'searxng'} onClick={() => void searxAction('start')} />
          )}
          {searx?.status && ['running', 'unhealthy'].includes(searx.status.state) && (
            <IconButton icon={Square} tone="stop" label="Stop SearXNG" disabled={busy !== null} busy={busy === 'searxng'} onClick={() => void searxAction('stop')} />
          )}
          {(searx?.status?.state === 'running' || Boolean(searx?.address)) && (
            <IconButton icon={FlaskConical} busy={busy === 'searxng'} label="Test SearXNG with one search" disabled={busy !== null} onClick={() => void test('searxng')} />
          )}
        </div>
        <form
          className="flex items-end gap-2 pl-4"
          onSubmit={(event) => {
            event.preventDefault();
            void saveAddress();
          }}
        >
          <div className="min-w-0 flex-1">
            <Field label="Address of a SearXNG you run elsewhere">
              <input type="url" inputMode="url" autoComplete="off" spellCheck={false} maxLength={SEARXNG_ADDRESS_MAX} placeholder="https://search.example.net" className={field} value={address ?? searx?.address ?? ''} onChange={(event) => setAddress(event.target.value)} />
            </Field>
          </div>
          <IconButton icon={Save} tone="good" type="submit" label="Save address" disabled={busy !== null} />
        </form>
        <p className="pl-4 text-[13px] leading-5 text-ink-400">Searches use it when set. It is only ever asked to search.</p>
        <Say result={result.searxng ?? null} />
      </section>

      <section aria-label="DuckDuckGo" className="space-y-3">
        <Switch
          label="DuckDuckGo (experimental, unofficial)"
          hint="Asked beside the others. It reads their public results page, so it can stop working at any time; it is then left alone for half an hour."
          checked={view.duckduckgo}
          onChange={(on) => void setDuckDuckGo(on)}
        />
        {view.duckduckgo && (
          <div className="flex flex-wrap items-center gap-3">
            <IconButton icon={FlaskConical} busy={busy === 'duckduckgo'} label="Test DuckDuckGo with one search" disabled={busy !== null} onClick={() => void test('duckduckgo')} />
          </div>
        )}
        <Say result={result.duckduckgo ?? null} />
      </section>
    </div>
  );
}
