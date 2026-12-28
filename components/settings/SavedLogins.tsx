'use client';

import { Plus, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Button, Dialog, IconButton } from '@/components/ui';
import { field } from '@/components/ui/Field';
import type { BrowsersView } from '@/lib/browser-bridge/types';

/** Sign-ins the agent may use. The password goes to the Mac's Keychain and is never shown again, here or to the model. */
export function SavedLogins({ logins, onView }: { logins: NonNullable<BrowsersView['logins']>; onView: (view: BrowsersView) => void }) {
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<(typeof logins)[number] | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const send = async (body: object): Promise<boolean> => {
    setBusy(true);
    setProblem(null);
    const response = await fetch('/api/browsers', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
    const answer = (await response?.json().catch(() => null)) as (BrowsersView & { error?: string }) | null;
    setBusy(false);
    if (response?.ok && answer) {
      onView(answer);
      return true;
    }
    setProblem(answer?.error ?? 'Codoptic did not answer. Try again.');
    return false;
  };
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const given = new FormData(event.currentTarget);
    if (await send({ do: 'saveLogin', site: given.get('site'), user: given.get('user'), password: given.get('password') })) setAdding(false);
  };
  return (
    <section aria-labelledby="saved-logins" className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h3 id="saved-logins" className="text-sm font-medium text-ink-100">Sign-ins</h3>
          <p className="text-[13px] leading-5 text-ink-400">The agent signs in with what your browser fills in, or with one saved here. The model never sees passwords.</p>
        </div>
        <IconButton icon={Plus} tone="go" label="Add a sign-in" tip="Add" onClick={() => { setProblem(null); setAdding(true); }} />
      </div>
      {logins.length > 0 && (
        <ul className="divide-y divide-ink-700 border-y border-ink-700">
          {logins.map((login) => (
            <li key={login.id} className="flex items-center gap-3 py-2">
              <div className="min-w-0 flex-1"><p className="truncate text-sm text-ink-100">{login.site.replace(/^https:\/\//, '')}</p><p className="truncate text-[13px] leading-5 text-ink-400">{login.user}</p></div>
              <IconButton icon={Trash2} tone="stop" label={`Remove ${login.user} on ${login.site.replace(/^https?:\/\//, '')}`} onClick={() => { setProblem(null); setRemoving(login); }} />
            </li>
          ))}
        </ul>
      )}
      {adding && (
        <Dialog title="Add a sign-in" description="Kept in this Mac’s Keychain and used only on this exact address." onClose={() => setAdding(false)} actions={<><Button onClick={() => setAdding(false)}>Cancel</Button><Button type="submit" form="add-login" tone="go" filled busy={busy}>Save</Button></>}>
          <form id="add-login" onSubmit={(event) => void save(event)} autoComplete="off" className="space-y-3">
            <label className="block space-y-1 text-[13px] text-ink-300"><span>Address</span><input name="site" required placeholder="https://example.com" inputMode="url" autoCapitalize="off" spellCheck={false} className={field} /></label>
            <label className="block space-y-1 text-[13px] text-ink-300"><span>User name or email</span><input name="user" required autoCapitalize="off" spellCheck={false} autoComplete="off" className={field} /></label>
            <label className="block space-y-1 text-[13px] text-ink-300"><span>Password</span><input name="password" type="password" required autoComplete="new-password" className={field} /></label>
            <p className="text-[13px] leading-5 text-ink-400">With Full access on, commands the agent runs could read your Keychain items too. Save only sign-ins you are happy for it to use.</p>
            {problem && <p role="alert" className="text-[13px] leading-5 text-danger">{problem}</p>}
          </form>
        </Dialog>
      )}
      {removing && (
        <Dialog title="Remove this sign-in?" description={`${removing.user} on ${removing.site}`} onClose={() => setRemoving(null)} actions={<><Button onClick={() => setRemoving(null)}>Keep</Button><Button icon={Trash2} tone="stop" filled busy={busy} onClick={() => void send({ do: 'removeLogin', id: removing.id }).then((ok) => { if (ok) setRemoving(null); })}>Remove</Button></>}>
          {problem && <p role="alert" className="text-[13px] leading-5 text-danger">{problem}</p>}
        </Dialog>
      )}
    </section>
  );
}
