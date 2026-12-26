'use client';

import { useEffect, useState } from 'react';
import type { SearchSettingsView } from '@/lib/search/store';
import { Check, CircleAlert, Send } from 'lucide-react';
import { Button, Field, Switch, field } from '@/components/ui';

type View = SearchSettingsView;
type Provider = SearchSettingsView['providers'][number]['id'];
type Result = { ok: boolean; text: string };

const NAMES: Record<Provider, string> = { exa: 'Exa', tavily: 'Tavily', brave: 'Brave Search', firecrawl: 'Firecrawl' };
const STATE_WORDS = { env: 'Key in .env.local', added: 'Key added here', none: 'No key' } as const;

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
  const [result, setResult] = useState<Partial<Record<Provider | 'duckduckgo', Result>>>({});
  const [drafts, setDrafts] = useState<Partial<Record<Provider, string>>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let left = false;
    void call('/api/search/settings').then((read) => {
      if (left) return;
      if (read.ok) setView(read.value as View);
      else setLoadError(read.error);
    });
    return () => {
      left = true;
    };
  }, []);

  if (!view) return <p className="text-[13px] text-ink-400">{loadError ?? 'Loading…'}</p>;

  const apply = (next: View) => setView(next);
  const note = (key: Provider | 'duckduckgo', text: string, ok: boolean) => setResult((all) => ({ ...all, [key]: { ok, text } }));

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

  const setDuckDuckGo = async (on: boolean) => {
    const saved = await call('/api/search/settings', { method: 'PUT', body: JSON.stringify({ duckduckgo: on }) });
    if (!saved.ok) return note('duckduckgo', saved.error, false);
    apply(saved.value as View);
  };

  const test = async (id: Provider | 'duckduckgo') => {
    setBusy(id);
    const tried = await call('/api/search/test', { method: 'POST', body: JSON.stringify({ provider: id }) });
    setBusy(null);
    if (tried.ok) note(id, (tried.value as { message: string }).message, true);
    else note(id, tried.error, false);
  };

  return (
    <div className="space-y-6">
      <p className="text-[13px] leading-5 text-ink-400">
        Search uses your own keys first, then FreeRouter. A key typed here is saved on this computer, not in a repository, and is never shown again. Keys in .env.local work as well.
      </p>

      {view.providers.map((row) => {
        const added = view.providers.find((p) => p.id === row.id)!;
        const keys = Array.from({ length: added.added }, (_, index) => index);
        return (
          <section key={row.id} aria-label={NAMES[row.id]} className="space-y-3 border-t border-ink-700 pt-5 first:border-0 first:pt-0">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-medium text-ink-100">{NAMES[row.id]}</h3>
                <p className="text-[13px] text-ink-400">{STATE_WORDS[row.state]}{added.added ? ` · ${added.added} added here` : ''}</p>
              </div>
              <Button icon={Send} disabled={busy !== null || row.state === 'none'} busy={busy === row.id} onClick={() => void test(row.id)}>
                Test
              </Button>
            </div>
            {keys.map((index) => (
              <div key={index} className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-ink-700 px-3 py-2 text-[13px] text-ink-300">
                <span>Key {index + 1}, added here</span>
                <Button tone="stop" disabled={busy !== null} onClick={() => void removeKey(row.id, index)}>
                  Remove key {index + 1}
                </Button>
              </div>
            ))}
            <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
              <Field label={`${NAMES[row.id]} key`}>
                <input
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  className={field}
                  value={drafts[row.id] ?? ''}
                  onChange={(event) => setDrafts((all) => ({ ...all, [row.id]: event.target.value }))}
                />
              </Field>
              <Button tone="good" disabled={busy !== null} busy={busy === row.id && !keys.length} onClick={() => void addKey(row.id)}>
                Add key
              </Button>
            </div>
            <Say result={result[row.id] ?? null} />
          </section>
        );
      })}

      <section aria-label="DuckDuckGo" className="space-y-3 border-t border-ink-700 pt-5">
        <Switch
          label="DuckDuckGo, last resort (experimental, unofficial)"
          hint="Used only when no key and FreeRouter both fail. DuckDuckGo has no official search API for this, so it can be refused or change at any time. Results are cached for 15 minutes and requests are spaced two seconds apart."
          checked={view.duckduckgo}
          onChange={(on) => void setDuckDuckGo(on)}
        />
        <p className="text-[13px] text-ink-400">{view.duckduckgo ? 'On' : 'Off'}</p>
        {view.duckduckgo && (
          <div className="flex flex-wrap items-center gap-3">
            <Button icon={Send} disabled={busy !== null} busy={busy === 'duckduckgo'} onClick={() => void test('duckduckgo')}>
              Test
            </Button>
          </div>
        )}
        <Say result={result.duckduckgo ?? null} />
      </section>
    </div>
  );
}
