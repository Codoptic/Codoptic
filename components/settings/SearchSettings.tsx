'use client';

import { useEffect, useState } from 'react';
import type { SearchSettingsView } from '@/lib/search/store';
import { Check, CircleAlert, FlaskConical, KeyRound, Plus, Send, Trash2, X } from 'lucide-react';
import { Button, Field, IconButton, Switch, field } from '@/components/ui';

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
  const [open, setOpen] = useState<Provider | null>(null);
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
        Your own keys are used first, in this order, then FreeRouter. A key stays on this Mac and is never shown again.
      </p>

      <div>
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
                <IconButton icon={Trash2} tone="stop" label={`Remove key ${index + 1}`} disabled={busy !== null} onClick={() => void removeKey(row.id, index)} />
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

      <section aria-label="DuckDuckGo" className="space-y-3">
        <Switch
          label="DuckDuckGo, last resort (experimental, unofficial)"
          hint="Used only when no key and FreeRouter both fail. It reads their public results page, so it can stop working at any time."
          checked={view.duckduckgo}
          onChange={(on) => void setDuckDuckGo(on)}
        />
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
