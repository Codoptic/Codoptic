'use client';

import React, { useCallback, useEffect, useState, type FormEvent } from 'react';
import { LogIn, LogOut, Plus, Power, PowerOff, RefreshCw, Trash2 } from 'lucide-react';
import type { PluginReport } from '@/lib/code-space/runtime/mcp/plugins';
import { Button, IconButton } from '@/components/ui';
import { field } from '@/components/ui/Field';
import {
  addToolServer,
  fetchPlugins,
  fetchToolServers,
  removeToolServer,
  setPluginApproval,
  setToolServerOff,
  signOutToolServer,
  startToolServerSignIn,
  type ToolServerList,
} from '@/lib/code-space/client/toolServersRequests';
import type { ServerState, ServerStatus } from '@/lib/code-space/runtime/mcp/serverStatus';

/**
 * The tool servers the agent may use in this project. Each row says what a run would get: connected with N tools, needs sign-in,
 * needs approval, or the exact failure. Sign-in opens the provider's page on the person's click only. The person's own servers can
 * be turned off, removed, or added here; a project's servers are listed and changed in its mcp.json.
 */

const STATE_WORD: Record<ServerState, string> = {
  connected: 'Connected',
  needs_sign_in: 'Needs sign-in',
  needs_approval: 'Needs approval',
  untrusted_folder: 'Folder not trusted',
  off: 'Off',
  failed: 'Failed',
};

const SIGNOUT_NOTE: Record<string, string> = {
  revoked: 'Signed out. The server revoked the sign-in.',
  no_endpoint: 'Signed out here. This server publishes no way to revoke a sign-in, so its token stays valid until it expires.',
  failed: 'Signed out here. The server did not confirm the revoke.',
  nothing_to_revoke: 'Signed out.',
  not_attempted: 'Signed out here. Nothing was revoked at the server.',
};

function ToolCount({ server }: { server: ServerStatus }) {
  if (server.state !== 'connected') return null;
  const count = server.tools.length;
  return <span>{count === 1 ? '1 tool' : `${count} tools`}</span>;
}

function ServerRow({ server, busy, onSignIn, onSignOut, onToggle, onRemove }: {
  server: ServerStatus;
  busy: boolean;
  onSignIn: (name: string) => void;
  onSignOut: (name: string) => void;
  onToggle: (name: string, off: boolean) => void;
  onRemove: (name: string) => void;
}) {
  const yours = server.scope === 'user';
  const remote = server.transport === 'http';
  const needsSignIn = server.state === 'needs_sign_in';
  return (
    <li className="rounded-md border border-ink-700 bg-ink-900 p-3" data-state={server.state}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <span className="min-w-0 truncate text-sm font-semibold text-ink-100">{server.name}</span>
        <span className="text-[13px] text-ink-400">{yours ? 'Your list' : 'This project'}</span>
        <span className="text-[13px] text-ink-400">{remote ? 'Remote' : 'Local program'}</span>
        <span className="text-sm font-medium text-ink-100">{STATE_WORD[server.state]}</span>
        <ToolCount server={server} />
        {remote && server.signedIn !== undefined && <span className="text-[13px] text-ink-400">{server.signedIn ? 'Signed in' : 'Not signed in'}</span>}
      </div>
      <p className="mt-1 break-all font-mono text-[13px] text-ink-400">{server.target}</p>
      {server.reason && <p className="mt-1 text-sm text-ink-400">{server.reason}</p>}
      {server.tools.length > 0 && (
        <details className="mt-2">
          <summary className="cursor-pointer text-sm text-ink-400">Tools ({server.tools.length})</summary>
          <ul className="mt-1 space-y-0.5 font-mono text-[13px] text-ink-100">
            {server.tools.map((tool) => (
              <li key={tool}>{tool}</li>
            ))}
          </ul>
        </details>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {remote && (needsSignIn || server.signedIn !== true) && !server.disabled && (
          <Button icon={LogIn} tone="go" busy={busy} onClick={() => onSignIn(server.name)}>
            Sign in
          </Button>
        )}
        {remote && server.signedIn === true && (
          <Button icon={LogOut} tone="plain" busy={busy} onClick={() => onSignOut(server.name)}>
            Sign out
          </Button>
        )}
        {yours && (
          <>
            <Button icon={server.disabled ? Power : PowerOff} tone="warn" disabled={busy} onClick={() => onToggle(server.name, !server.disabled)}>
              {server.disabled ? 'Turn on' : 'Turn off'}
            </Button>
            <IconButton icon={Trash2} label={`Remove ${server.name}`} tip="Remove" tone="stop" disabled={busy} onClick={() => onRemove(server.name)} />
          </>
        )}
      </div>
    </li>
  );
}

function PluginRow({ plugin, busy, onApprove }: { plugin: PluginReport; busy: boolean; onApprove: (approve: boolean) => void }) {
  const adds = [
    plugin.skills.length ? `${plugin.skills.length} skill${plugin.skills.length === 1 ? '' : 's'}` : '',
    plugin.commands.length ? `${plugin.commands.length} command${plugin.commands.length === 1 ? '' : 's'}` : '',
    plugin.agents.length ? `${plugin.agents.length} agent${plugin.agents.length === 1 ? '' : 's'}` : '',
    plugin.servers.length ? `servers: ${plugin.servers.join(', ')}` : '',
    plugin.hookEvents.length ? `hooks for ${plugin.hookEvents.join(', ')} (not run)` : '',
  ].filter(Boolean);
  return (
    <li className="rounded-md border border-ink-700 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="font-medium text-ink-100">{plugin.name}</p>
          <p className="text-[13px] text-ink-400">{plugin.source === 'user' ? 'Your plugin folder' : 'This project'} · {plugin.approved ? 'Approved' : 'Not approved'}</p>
        </div>
        <Button tone={plugin.approved ? 'plain' : 'go'} busy={busy} onClick={() => onApprove(!plugin.approved)}>
          {plugin.approved ? 'Turn off' : 'Approve'}
        </Button>
      </div>
      <p className="mt-2 text-sm text-ink-300">{adds.length ? `Adds ${adds.join('; ')}.` : 'Adds nothing this build runs.'}</p>
      {plugin.problems.length > 0 && <ul className="mt-2 list-disc pl-5 text-[13px] text-warn-300">{plugin.problems.map((problem) => <li key={problem}>{problem}</li>)}</ul>}
    </li>
  );
}

export function ToolServersScreen({ rootPath }: { rootPath: string | null }) {
  const [list, setList] = useState<ToolServerList | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyName, setBusyName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [kind, setKind] = useState<'address' | 'command'>('address');
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const [args, setArgs] = useState('');
  const [plugins, setPlugins] = useState<PluginReport[]>([]);

  const load = useCallback(async () => {
    if (!rootPath) return;
    setLoading(true);
    const outcome = await fetchToolServers(rootPath);
    const pluginOutcome = await fetchPlugins(rootPath);
    setLoading(false);
    if (pluginOutcome.ok) setPlugins(pluginOutcome.value);
    if (outcome.ok) {
      setList(outcome.value);
      setError(null);
    } else {
      setError(outcome.error);
    }
  }, [rootPath]);

  useEffect(() => {
    setList(null);
    setNotice(null);
    void load();
  }, [load]);

  const run = async (name: string | null, action: () => Promise<{ ok: true } | { ok: false; error: string }>, done?: string) => {
    setBusyName(name);
    setError(null);
    setNotice(null);
    const outcome = await action();
    setBusyName(null);
    if (!outcome.ok) {
      setError(outcome.error);
      return false;
    }
    if (done) setNotice(done);
    await load();
    return true;
  };

  const signIn = async (serverName: string) => {
    if (!rootPath) return;
    setBusyName(serverName);
    setError(null);
    setNotice(null);
    const outcome = await startToolServerSignIn(rootPath, serverName);
    setBusyName(null);
    if (!outcome.ok) {
      setError(outcome.error);
      return;
    }
    if (!outcome.value) {
      setNotice('Already signed in.');
      await load();
      return;
    }
    // Opened on this click only. The host is named so the person can check where the page is.
    let host = 'the provider';
    try {
      host = new URL(outcome.value).host;
    } catch {
      // Keep the fallback wording.
    }
    window.open(outcome.value, '_blank', 'noopener,noreferrer');
    setNotice(`Sign-in opened at ${host}. Finish it in that tab, then use Refresh here.`);
  };

  const signOut = async (serverName: string) => {
    if (!rootPath) return;
    setBusyName(serverName);
    setError(null);
    setNotice(null);
    const outcome = await signOutToolServer(rootPath, serverName);
    setBusyName(null);
    if (!outcome.ok) {
      setError(outcome.error);
      return;
    }
    setNotice(SIGNOUT_NOTE[outcome.value] ?? 'Signed out.');
    await load();
  };

  const add = async (event: FormEvent) => {
    event.preventDefault();
    const trimmedName = name.trim();
    const trimmedValue = value.trim();
    if (!trimmedName || !trimmedValue) return;
    const server = kind === 'address'
      ? { name: trimmedName, url: trimmedValue }
      : { name: trimmedName, command: trimmedValue, args: args.trim() ? args.trim().split(/\s+/) : [] };
    const ok = await run(trimmedName, () => addToolServer(server), `Added ${trimmedName}. It runs after you approve it in a run.`);
    if (ok) {
      setName('');
      setValue('');
      setArgs('');
      setAdding(false);
    }
  };

  if (!rootPath) return <p className="text-sm text-ink-400">Open a project first. Its tool servers are listed here.</p>;

  const servers = list?.servers ?? [];
  const yours = servers.filter((server) => server.scope === 'user');
  const project = servers.filter((server) => server.scope === 'project');

  return (
    <div className="space-y-4 text-sm text-ink-100">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-ink-400">Each row shows what a run gets from that server right now.</p>
        <IconButton icon={RefreshCw} label="Refresh" tip="Refresh the list" tone="plain" busy={loading} onClick={() => void load()} />
      </div>
      {notice && <p role="status" className="rounded-md border border-ink-700 p-2 text-ink-100">{notice}</p>}
      {error && <p role="alert" className="rounded-md border border-danger p-2 text-danger">{error}</p>}
      {list?.findings.map((finding) => (
        <p key={finding} className="text-[13px] text-warn">{finding}</p>
      ))}

      <section aria-labelledby="your-tool-servers">
        <h3 id="your-tool-servers" className="mb-2 font-semibold text-ink-100">Your servers</h3>
        {yours.length === 0 && <p className="text-ink-400">None yet. Add one below.</p>}
        <ul className="space-y-2">
          {yours.map((server) => (
            <ServerRow key={server.name} server={server} busy={busyName === server.name} onSignIn={signIn} onSignOut={signOut} onToggle={(serverName, off) => void run(serverName, () => setToolServerOff(serverName, off))} onRemove={(serverName) => void run(serverName, () => removeToolServer(serverName), `Removed ${serverName}.`)} />
          ))}
        </ul>

        {!adding ? (
          <div className="mt-3">
            <Button icon={Plus} tone="go" onClick={() => setAdding(true)}>
              Add a server
            </Button>
          </div>
        ) : (
          <form className="mt-3 space-y-3 rounded-md border border-ink-700 p-3" onSubmit={add}>
            <label className="block text-sm">
              <span className="mb-1 block text-ink-400">Name (lowercase letters, digits and hyphens)</span>
              <input className={field} value={name} maxLength={32} onChange={(event) => setName(event.target.value.toLowerCase())} />
            </label>
            <label className="block text-sm">
              <span className="mb-1 block text-ink-400">Kind</span>
              <select className={field} value={kind} onChange={(event) => setKind(event.target.value as 'address' | 'command')}>
                <option value="address">Address (https, or http on this computer)</option>
                <option value="command">Command on this computer</option>
              </select>
            </label>
            <label className="block text-sm">
              <span className="mb-1 block text-ink-400">{kind === 'address' ? 'Address' : 'Program, as an absolute path or a plain name'}</span>
              <input className={field} value={value} onChange={(event) => setValue(event.target.value)} placeholder={kind === 'address' ? 'https://example.com/mcp' : '/usr/local/bin/my-server'} />
            </label>
            {kind === 'command' && (
              <label className="block text-sm">
                <span className="mb-1 block text-ink-400">Arguments, separated by spaces (optional)</span>
                <input className={field} value={args} onChange={(event) => setArgs(event.target.value)} />
              </label>
            )}
            <div className="flex flex-wrap gap-2">
              <Button type="submit" tone="go" busy={busyName === name.trim() && name.trim() !== ''} disabled={!name.trim() || !value.trim()}>
                Add
              </Button>
              <Button tone="plain" onClick={() => setAdding(false)}>
                Cancel
              </Button>
            </div>
            <p className="text-[13px] text-ink-400">Secrets are not stored here. A remote server signs in through its own sign-in page.</p>
          </form>
        )}
      </section>

      <section aria-labelledby="plugins">
        <h3 id="plugins" className="mb-2 font-semibold text-ink-100">Plugins</h3>
        <p className="mb-2 text-[13px] text-ink-400">Nothing in a plugin is used until you approve it. If its files change, you are asked again.</p>
        {plugins.length === 0 && <p className="text-ink-400">No plugins in your plugin folder or this project&apos;s.</p>}
        <ul className="space-y-2">
          {plugins.map((plugin) => (
            <PluginRow key={`${plugin.source}-${plugin.name}`} plugin={plugin} busy={busyName === `plugin:${plugin.name}`} onApprove={(approve) => void run(`plugin:${plugin.name}`, () => setPluginApproval(rootPath ?? '', plugin, approve), approve ? `Approved ${plugin.name}.` : `Turned off ${plugin.name}.`)} />
          ))}
        </ul>
      </section>

      {project.length > 0 && (
        <section aria-labelledby="project-tool-servers">
          <h3 id="project-tool-servers" className="mb-2 font-semibold text-ink-100">This project</h3>
          <p className="mb-2 text-[13px] text-ink-400">Read from this project&apos;s mcp.json. Change them in that file.</p>
          <ul className="space-y-2">
            {project.map((server) => (
              <ServerRow key={server.name} server={server} busy={busyName === server.name} onSignIn={signIn} onSignOut={signOut} onToggle={() => undefined} onRemove={() => undefined} />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
