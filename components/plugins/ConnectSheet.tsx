'use client';

import { useState } from 'react';
import { Button, Dialog, ErrorLine, Segmented } from '@/components/ui';
import { field } from '@/components/ui/Field';
import { DEFAULTS, type CatalogueApp, type ConnectedApp, type PluginAction, type PluginAnswer, type Permission } from '@/lib/plugins/types';
import { firstTry } from '@/lib/plugins/view';

type Run = (key: string, action: PluginAction) => Promise<PluginAnswer | null>;

const READING: Array<{ id: Permission; label: string }> = [
  { id: 'allow', label: 'By itself' },
  { id: 'ask', label: 'Ask me' },
];
const CHANGES: Array<{ id: Permission; label: string }> = [
  { id: 'ask', label: 'Ask me' },
  { id: 'allow', label: 'By itself' },
];

/**
 * Connecting one app. The same sheet serves each way of signing in: the choices and Connect; a key; a client the person registers; or a
 * command on this Mac. For a browser sign-in the page opens inside the press, and the sheet waits until the service says the app is on.
 */
export function ConnectSheet({ app, run, onClose, onOn }: { app: CatalogueApp; run: Run; onClose: () => void; onOn: (line: string | null) => void }) {
  const [reading, setReading] = useState<Permission>(DEFAULTS.read);
  const [changes, setChanges] = useState<Permission>(DEFAULTS.write);
  const [key, setKey] = useState('');
  const [clientId, setClientId] = useState('');
  const [choosing, setChoosing] = useState<string | null>(null);
  const [folderSays, setFolderSays] = useState<Record<string, string>>({});
  /** The Mac's own folder chooser: the folder it returns fills the field, and a cancel changes nothing. */
  const chooseFolder = async (key: string) => {
    setChoosing(key);
    setFolderSays((current) => ({ ...current, [key]: '' }));
    try {
      const response = await fetch('/api/plugins/folder', { method: 'POST', cache: 'no-store' });
      const answer = (await response.json().catch(() => null)) as { ok?: boolean; path?: string; says?: string } | null;
      if (answer?.ok && answer.path) setValues((current) => ({ ...current, [key]: answer.path as string }));
      else setFolderSays((current) => ({ ...current, [key]: answer?.says ?? 'No folder was chosen. Type the folder instead.' }));
    } catch {
      setFolderSays((current) => ({ ...current, [key]: 'No folder was chosen. Type the folder instead.' }));
    } finally {
      setChoosing(null);
    }
  };
  const [values, setValues] = useState<Record<string, string>>({});
  const [phase, setPhase] = useState<'choose' | 'waiting'>('choose');
  const [openUrl, setOpenUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);

  const connect = async () => {
    // Opened inside the press, so the browser counts it as the person's own click. It is pointed at the sign-in page once the answer comes.
    const tab = app.signIn === 'browser' ? window.open('about:blank', '_blank') : null;
    if (tab) tab.opener = null;
    setError(null);
    setWorking(true);
    const answer = await run(`connect:${app.id}`, {
      do: 'connect',
      id: app.id,
      defaults: { read: reading, write: changes },
      key: key.trim() || undefined,
      clientId: clientId.trim() || undefined,
      values: app.asks?.length ? values : undefined,
    }).finally(() => setWorking(false));
    if (!answer) {
      tab?.close();
      return;
    }
    if (!answer.ok) {
      tab?.close();
      setError(answer.says);
      return;
    }
    if (answer.open) {
      setOpenUrl(answer.open);
      if (tab) tab.location.href = answer.open;
    } else {
      tab?.close();
    }
    const after = answer.view.connected.find((item: ConnectedApp) => item.id === app.id);
    if (after?.state === 'on') {
      const line = firstTry(app);
      onOn(line ? `${app.name} is on. Try: ${line}` : `${app.name} is on.`);
      return;
    }
    if (answer.open || after?.state === 'connecting') setPhase('waiting');
  };

  const cancel = async () => {
    if (phase === 'waiting') await run(`cancel:${app.id}`, { do: 'disconnect', id: app.id });
    onClose();
  };

  const choose = app.signIn === 'browser' || app.signIn === 'none';
  const actions = phase === 'waiting' ? (
    <Button onClick={cancel}>Cancel</Button>
  ) : (
    <>
      <Button onClick={onClose}>Cancel</Button>
      <Button filled tone="go" busy={working} disabled={(app.signIn === 'key' && key.trim() === '') || (app.asks ?? []).some((ask) => !(values[ask.key] ?? '').trim())} onClick={connect}>
        Connect
      </Button>
    </>
  );

  return (
    <Dialog title={phase === 'waiting' ? `Signing in to ${app.name}` : `Connect ${app.name}`} description={app.purpose} onClose={onClose} actions={actions} width={480}>
      <div className="flex flex-col gap-4">
        {phase === 'waiting' ? (
          <div className="flex flex-col gap-2" role="group" aria-label="Signing in">
            <p className="text-ink-100">Finish signing in on the page that opened.</p>
            {openUrl && (
              <a href={openUrl} target="_blank" rel="noopener noreferrer" className="w-fit text-accent underline underline-offset-2">
                Open the sign-in page again
              </a>
            )}
            <p className="text-[13px] text-ink-400">Codoptic checks again every few seconds until you are back.</p>
          </div>
        ) : (
          <>
            {app.asks && app.asks.length > 0 && (
              <div className="flex flex-col gap-2">
                {app.yourAddress && <p className="text-ink-300">Needs your address. Codoptic cannot check {app.name} until you type yours.</p>}
                {app.asks.map((ask) => (
                  <label key={ask.key} className="flex flex-col gap-1.5 text-[13px] font-medium text-ink-300">
                    {ask.label}
                    <input value={values[ask.key] ?? ''} onChange={(event) => setValues({ ...values, [ask.key]: event.target.value })} placeholder={ask.example} className={field} spellCheck={false} />
                    {ask.kind === 'folder' && (
                      <span className="flex flex-wrap items-center gap-2 font-normal">
                        <Button onClick={() => void chooseFolder(ask.key)} disabled={choosing !== null}>Choose on this Mac</Button>
                        <span className="text-ink-400">or type the path above</span>
                      </span>
                    )}
                    {folderSays[ask.key] && <span role="alert" className="font-normal text-danger">{folderSays[ask.key]}</span>}
                  </label>
                ))}
              </div>
            )}
            {choose && (
              <div className="flex flex-col gap-3">
                <div className="flex flex-col gap-1.5">
                  <span className="text-[13px] font-medium text-ink-300">Reading</span>
                  <Segmented label="Reading" value={reading} options={READING} onChange={setReading} />
                </div>
                <div className="flex flex-col gap-1.5">
                  <span className="text-[13px] font-medium text-ink-300">Changes</span>
                  <Segmented label="Changes" value={changes} options={CHANGES} onChange={setChanges} />
                </div>
              </div>
            )}
            {app.signIn === 'key' && (
              <div className="flex flex-col gap-2">
                <label className="flex flex-col gap-1.5 text-[13px] font-medium text-ink-300">
                  Key
                  <input type="password" autoComplete="off" spellCheck={false} value={key} onChange={(event) => setKey(event.target.value)} className={field} data-autofocus />
                </label>
                {app.docs && (
                  <a href={app.docs} target="_blank" rel="noopener noreferrer" className="w-fit text-accent underline underline-offset-2">
                    Make a key on {app.name}&apos;s page
                  </a>
                )}
                <p className="text-[13px] text-ink-400">Kept in your Mac&apos;s keychain.</p>
              </div>
            )}
            {app.signIn === 'own_client' && (
              <div className="flex flex-col gap-2">
                <ol className="list-decimal space-y-1 pl-5 text-ink-200">
                  <li>Open {app.name}&apos;s developer page.</li>
                  <li>Register Codoptic as an app there.</li>
                  <li>Paste the client ID it gives you below.</li>
                </ol>
                {app.docs && (
                  <a href={app.docs} target="_blank" rel="noopener noreferrer" className="w-fit text-accent underline underline-offset-2">
                    Read the steps on {app.name}&apos;s page
                  </a>
                )}
                <label className="flex flex-col gap-1.5 text-[13px] font-medium text-ink-300">
                  Client ID
                  <input value={clientId} onChange={(event) => setClientId(event.target.value)} className={field} spellCheck={false} />
                </label>
              </div>
            )}
            {app.signIn === 'mac' && app.command && (
              <div className="flex flex-col gap-2">
                <p className="text-ink-300">Codoptic will run this on your Mac:</p>
                <code className="break-all rounded-md border border-ink-700 bg-ink-950 p-2.5 font-mono text-[13px] text-ink-100">
                  {[app.command.program, ...app.command.args].join(' ')}
                </code>
                <p className="text-[13px] text-ink-400">Sign in to {app.name} on this Mac first, in its own tool.</p>
              </div>
            )}
            <ErrorLine message={error} />
          </>
        )}
      </div>
    </Dialog>
  );
}
