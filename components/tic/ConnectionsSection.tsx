'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { field } from '@/components/ui/Field';
import type { ConnectionView } from '@/lib/tic/connectors/connections';
import { EmptyNote, Heading, type Act } from './shared';

/**
 * The tool servers the person has connected. Test asks a server which tools it offers; Repair is Test again after a token
 * is added. A token is typed into the field below and goes straight to the keychain: it is never shown again, never sent
 * in chat, and cleared from the field once saved.
 */
export function ConnectionsSection({ ticId, connections, live, act, onWrite }: { ticId: string; connections: ConnectionView[]; live: boolean; act: Act; onWrite: (text: string) => void }) {
  const [results, setResults] = useState<Record<string, string>>({});
  const [tokens, setTokens] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);

  const test = async (name: string) => {
    setBusy(name);
    const reply = await act({ do: 'connection.test', tic: ticId, name });
    setResults((prev) => ({ ...prev, [name]: reply.ok ? (reply as { text?: string }).text ?? 'It answered.' : (reply as { error?: string }).error ?? 'It did not answer. Check it is running, then test again.' }));
    setBusy(null);
  };
  const saveToken = async (name: string) => {
    const token = tokens[name] ?? '';
    setBusy(name);
    const reply = await act({ do: 'connection.token', tic: ticId, name, token });
    setTokens((prev) => ({ ...prev, [name]: '' }));
    setResults((prev) => ({ ...prev, [name]: reply.ok ? 'Token saved in the keychain. Test it to repair the connection.' : (reply as { error?: string }).error ?? 'The token was not saved.' }));
    setBusy(null);
  };
  const signIn = async (name: string) => {
    setBusy(name);
    const reply = await act({ do: 'connection.signin', tic: ticId, name });
    const url = (reply as { url?: string | null }).url;
    if (reply.ok && url) window.open(url, '_blank', 'noopener,noreferrer');
    setResults((prev) => ({ ...prev, [name]: reply.ok ? (reply as { text?: string }).text ?? '' : (reply as { error?: string }).error ?? 'Sign-in did not start. Check the server is turned on and approved.' }));
    setBusy(null);
  };
  const remove = async (name: string) => {
    setBusy(name);
    await act({ do: 'connection.remove', tic: ticId, name });
    setBusy(null);
  };

  return (
    <section aria-labelledby="connections-head" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Heading id="connections-head">Connections</Heading>
        <div className="flex flex-wrap gap-2">
          <Button filled tone="go" className="min-h-11" disabled={!live} title="Puts a request in the message box for you to finish. Nothing is connected until you say yes." onClick={() => onWrite('Connect Tic to ')}>Connect a server</Button>
          <Button filled className="min-h-11" disabled={!live} title="Puts a search in the message box. Results come from the public registry." onClick={() => onWrite('Find a server that ')}>Find a server</Button>
        </div>
      </div>
      {connections.length === 0 ? (
        <EmptyNote>No tool servers connected. Connect one by asking, or find one by what it does.</EmptyNote>
      ) : (
        <ul className="space-y-3">
          {connections.map((item) => (
            <li key={item.name} className="space-y-2 rounded-2xl border border-ink-600 p-4">
              <p className="text-[15px] font-semibold text-ink-100">{item.name}</p>
              <p className="break-all text-[13px] text-ink-300" title={item.kind === 'remote' ? 'The address it talks to' : 'The program it runs on this Mac'}>
                {item.kind === 'remote' ? 'Talks to' : 'Runs'} {item.where}
              </p>
              {item.kind === 'remote' && <p className="text-[13px] text-ink-300">{item.needsToken ? 'Needs sign-in or a password key. Not usable until one is added.' : item.hasToken ? 'Signed in. The key is kept safely on this Mac.' : 'Not signed in yet. Sign in below, or add a key.'}</p>}
              {results[item.name] && <p role="status" className="text-[14px] leading-6 text-ink-200">{results[item.name]}</p>}
              <div className="flex flex-wrap gap-2">
                <Button filled className="min-h-11" disabled={!live || busy === item.name} onClick={() => void test(item.name)} title="Asks it which tools it offers. Changes nothing.">
                  {results[item.name] && !/ can use: /.test(results[item.name] ?? '') ? 'Repair: test again' : 'Test'}
                </Button>
                <Button filled className="min-h-11" disabled={!live || busy === item.name} onClick={() => void remove(item.name)} title="Takes this server off your list.">Remove</Button>
              </div>
              {item.kind === 'remote' && (
                <form className="flex flex-wrap items-end gap-2" autoComplete="off" onSubmit={(event) => { event.preventDefault(); void saveToken(item.name); }}>
                  <label className="min-w-0 flex-1 space-y-1 text-[13px] text-ink-300">
                    <span>Key (typed here, kept safely on this Mac)</span>
                    <input type="password" name={`token-${item.name}`} autoComplete="new-password" spellCheck={false} value={tokens[item.name] ?? ''} onChange={(event) => setTokens((prev) => ({ ...prev, [item.name]: event.target.value }))} className={`${field} w-full`} />
                  </label>
                  <Button type="submit" filled className="min-h-11" disabled={!live || busy === item.name || !(tokens[item.name] ?? '').trim()}>Save key</Button>
                  <Button filled className="min-h-11" disabled={!live || busy === item.name} title="Opens the sign-in page in your browser. You sign in there yourself; Tic never sees your password." onClick={() => void signIn(item.name)}>Sign in</Button>
                </form>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
