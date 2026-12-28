'use client';

import { useState } from 'react';
import { FlaskConical, KeyRound, Trash2 } from 'lucide-react';
import { Button, Dialog, field, Field, IconButton } from '@/components/ui';
import type { ActResult } from '@/lib/remote/types';
import { confirmWithPasskey } from '../connection';
import { changePage, PageState, Said, useReadPage } from './settingsApi';
import type { PageProps } from './SettingsScreen';

interface KeysView {
  model: Array<{ id: string; state: 'env' | 'saved' | 'none' }>;
  search: Array<{ id: string; state: 'env' | 'added' | 'none'; saved: number }>;
}

const NAMES: Record<string, string> = { freerouter: 'FreeRouter', openai: 'OpenAI', anthropic: 'Anthropic', gemini: 'Gemini', foundry: 'Foundry', grok: 'Grok', mistral: 'Mistral', deepseek: 'DeepSeek', nvidia: 'NVIDIA', openrouter: 'OpenRouter', exa: 'Exa', tavily: 'Tavily', brave: 'Brave Search', firecrawl: 'Firecrawl' };

/** Words for where a key comes from. A key itself is never shown. */
function stateWords(state: 'env' | 'saved' | 'added' | 'none'): string {
  if (state === 'env') return 'Set on your Mac’s environment';
  if (state === 'saved' || state === 'added') return 'Saved on your Mac';
  return 'Not set';
}

/** Add, replace or remove a key. Every save asks for the passkey first. The key is never read back, shown or logged. */
export function KeysPage({ live, onSaid }: PageProps) {
  const { loaded, reload } = useReadPage<KeysView>('keys');
  const [editing, setEditing] = useState<{ id: string; label: string } | null>(null);
  const [removing, setRemoving] = useState<{ id: string; label: string } | null>(null);
  const [testing, setTesting] = useState<string | null>(null);
  const [tested, setTested] = useState<Record<string, ActResult>>({});
  /** Runs the Mac's own check for one key. Nothing is written, so no passkey is asked. */
  const test = async (id: string) => {
    setTesting(id);
    setTested(({ [id]: _previous, ...rest }) => rest);
    const result = await checkOnMac(id);
    setTested((now) => ({ ...now, [id]: result }));
    setTesting(null);
  };
  return (
    <PageState loaded={loaded} reload={reload}>
      {(view) => (
        <div className="space-y-6">
          <p className="text-[13px] leading-5 text-ink-400">Keys are written here and never shown again. A key set in your Mac’s environment is used first.</p>
          <KeyGroup title="Models" rows={view.model.map((row) => ({ id: row.id, state: row.state, saved: row.state === 'saved' ? 1 : 0 }))} live={live} onAdd={(id) => setEditing({ id, label: NAMES[id] ?? id })} onRemove={(id) => setRemoving({ id, label: NAMES[id] ?? id })} testing={testing} tested={tested} onTest={(id) => void test(id)} />
          <KeyGroup title="Search" rows={view.search.map((row) => ({ id: row.id, state: row.state === 'added' ? 'saved' : row.state, saved: row.saved }))} live={live} onAdd={(id) => setEditing({ id, label: NAMES[id] ?? id })} onRemove={(id) => setRemoving({ id, label: NAMES[id] ?? id })} testing={testing} tested={tested} onTest={(id) => void test(id)} />
          {editing && <KeyDialog target={editing} onClose={() => setEditing(null)} onSaid={(result) => { setEditing(null); onSaid(result); }} />}
          {removing && <RemoveDialog target={removing} onClose={() => setRemoving(null)} onSaid={(result) => { setRemoving(null); onSaid(result); }} />}
        </div>
      )}
    </PageState>
  );
}

/** Asks the Mac to test a key with its own check. A lost line says so; nothing is retried by itself. */
async function checkOnMac(provider: string): Promise<ActResult> {
  try {
    const answer = await fetch('/api/phone/settings/keys/check', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ provider }) });
    if (answer.status === 401) {
      location.reload();
      return { ok: false, code: 'locked', said: 'Unlock Codoptic to go on.' };
    }
    const value = (await answer.json().catch(() => null)) as ActResult | null;
    return value && typeof value.ok === 'boolean' ? value : { ok: false, code: 'failed', said: 'Your Mac did not answer.' };
  } catch {
    return { ok: false, code: 'no_line', said: 'No answer from your Mac. Check the connection and try again.' };
  }
}

interface GroupProps { title: string; rows: Array<{ id: string; state: 'env' | 'saved' | 'added' | 'none'; saved: number }>; live: boolean; onAdd: (id: string) => void; onRemove: (id: string) => void; testing: string | null; tested: Record<string, ActResult>; onTest: (id: string) => void }

function KeyGroup({ title, rows, live, onAdd, onRemove, testing, tested, onTest }: GroupProps) {
  return (
    <section aria-label={`${title} keys`} className="space-y-2">
      <h2 className="text-[15px] font-medium text-ink-100">{title}</h2>
      <ul className="divide-y divide-ink-700 rounded-2xl border border-ink-700">
        {rows.map((row) => {
          const label = NAMES[row.id] ?? row.id;
          return (
            <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2">
              <div className="min-w-0 flex-1">
                <p className="text-base text-ink-100">{label}</p>
                <p className="text-[13px] text-ink-400">{stateWords(row.state)}</p>
              </div>
              <div className="flex gap-2">
                {row.state !== 'none' && <IconButton icon={FlaskConical} className="!h-11 !w-11" disabled={!live || testing !== null} busy={testing === row.id} onClick={() => onTest(row.id)} label={`Test the ${label} key`} tip={`Test the ${label} key`} />}
                <IconButton icon={KeyRound} tone="go" className="!h-11 !w-11" disabled={!live} onClick={() => onAdd(row.id)} label={`${row.state === 'none' ? 'Add' : 'Replace'} the ${label} key`} tip={row.state === 'none' ? `Add the ${label} key` : `Replace the ${label} key`} />
                {row.saved > 0 && <IconButton icon={Trash2} tone="stop" className="!h-11 !w-11" disabled={!live} onClick={() => onRemove(row.id)} label={`Remove the saved ${label} key`} tip={`Remove the saved ${label} key`} />}
              </div>
              {tested[row.id] && (tested[row.id]!.ok ? <p role="status" className="basis-full text-[13px] leading-5 text-ink-200">{tested[row.id]!.said}</p> : <Said text={tested[row.id]!.said} />)}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function KeyDialog({ target, onClose, onSaid }: { target: { id: string; label: string }; onClose: () => void; onSaid: (result: ActResult) => void }) {
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const save = async () => {
    setBusy(true);
    setSaid(null);
    // The passkey is checked once for this one save. Without it nothing is sent.
    const refused = await confirmWithPasskey('api-key');
    if (refused) {
      setBusy(false);
      return setSaid(refused);
    }
    const result = await changePage('keys', { toolCallId: 'api-key', provider: target.id, key });
    setBusy(false);
    if (result.ok) {
      setKey('');
      onSaid(result);
    } else {
      setSaid(result.said);
    }
  };
  return (
    <Dialog
      title={`Key for ${target.label}`}
      description="Paste the key. It is saved on your Mac and never shown again."
      onClose={onClose}
      actions={
        <div className="flex gap-2">
          <Button className="min-h-11 flex-1" onClick={onClose}>Cancel</Button>
          <Button className="min-h-11 flex-1" tone="go" filled busy={busy} disabled={!key.trim() || busy} onClick={() => void save()}>Save key</Button>
        </div>
      }
    >
      <Field label="Key">
        <input type="password" autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} value={key} onChange={(event) => setKey(event.target.value)} className={`${field} min-h-11`} />
      </Field>
      <Said text={said} />
    </Dialog>
  );
}

function RemoveDialog({ target, onClose, onSaid }: { target: { id: string; label: string }; onClose: () => void; onSaid: (result: ActResult) => void }) {
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const remove = async () => {
    setBusy(true);
    setSaid(null);
    const refused = await confirmWithPasskey('api-key');
    if (refused) {
      setBusy(false);
      return setSaid(refused);
    }
    const result = await changePage('keys', { toolCallId: 'api-key', provider: target.id, remove: true });
    setBusy(false);
    if (result.ok) onSaid(result);
    else setSaid(result.said);
  };
  return (
    <Dialog title={`Remove the ${target.label} key?`} description="The saved key is removed from your Mac. A key set in its environment stays." onClose={onClose} actions={<div className="flex gap-2"><Button className="min-h-11 flex-1" onClick={onClose}>Keep it</Button><Button className="min-h-11 flex-1" tone="stop" filled busy={busy} disabled={busy} onClick={() => void remove()}>Remove</Button></div>}>
      <Said text={said} />
    </Dialog>
  );
}
