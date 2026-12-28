'use client';

import React, { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Download, List, LogIn, LogOut, Plus, Power, PowerOff, RefreshCw, Search, ShieldCheck, Trash2, X } from 'lucide-react';
import type { PluginReport } from '@/lib/code-space/runtime/mcp/plugins';
import { Button, ErrorLine, IconButton, Segmented } from '@/components/ui';
import { field } from '@/components/ui/Field';
import {
  addToolServer,
  approveToolServer,
  fetchPlugins,
  checkToolServers,
  fetchToolServers,
  removeToolServer,
  setPluginApproval,
  setPluginOptions,
  addGitPlugin,
  addMarketplacePlugin,
  applyPluginUpdate,
  checkPluginUpdate,
  listGitMarketplace,
  previewGitPlugin,
  type GitPluginDiff,
  type GitPluginPreview,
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
  not_checked: 'Not checked',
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

function ServerRow({ server, busy, onApprove, onSignIn, onSignOut, onToggle, onRemove }: {
  server: ServerStatus;
  busy: boolean;
  onApprove: (name: string, fingerprint: string) => void;
  onSignIn: (name: string) => void;
  onSignOut: (name: string) => void;
  onToggle: (name: string, off: boolean) => void;
  onRemove: (name: string) => void;
}) {
  const yours = server.scope === 'user';
  const remote = server.transport === 'http';
  const needsSignIn = server.state === 'needs_sign_in';
  // Two steps on purpose: what it runs is read before the button that lets it run is there.
  const [reading, setReading] = useState(false);
  const approval = server.approval;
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
            {server.tools.map((tool) => {
              const detail = server.toolDetails?.find((item) => item.name === tool);
              return (
                <li key={tool}>
                  {tool}
                  {detail?.changes && <span className="ml-2 text-ink-400">may change things</span>}
                </li>
              );
            })}
          </ul>
        </details>
      )}
      {reading && approval && <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-md border border-ink-700 p-2 font-mono text-[13px] text-ink-100">{approval.card}</pre>}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {approval && !reading && (
          <IconButton icon={ShieldCheck} tone="go" label={`Review ${server.name}`} tip="Review" onClick={() => setReading(true)} />
        )}
        {approval && reading && (
          <>
            <Button icon={ShieldCheck} tone="go" busy={busy} onClick={() => onApprove(server.name, approval.fingerprint)}>
              Approve
            </Button>
            <IconButton icon={X} tone="plain" label={`Not now for ${server.name}`} tip="Not now" onClick={() => setReading(false)} />
          </>
        )}
        {remote && !approval && (needsSignIn || server.signedIn !== true) && !server.disabled && (
          <IconButton icon={LogIn} tone="go" label={`Sign in to ${server.name}`} tip="Sign in" busy={busy} onClick={() => onSignIn(server.name)} />
        )}
        {remote && server.signedIn === true && (
          <IconButton icon={LogOut} label={`Sign out of ${server.name}`} tip="Sign out" tone="plain" busy={busy} onClick={() => onSignOut(server.name)} />
        )}
        {yours && (
          <>
            <IconButton icon={server.disabled ? Power : PowerOff} label={`${server.disabled ? 'Turn on' : 'Turn off'} ${server.name}`} tip={server.disabled ? 'Turn on' : 'Turn off'} tone="warn" disabled={busy} onClick={() => onToggle(server.name, !server.disabled)} />
            <IconButton icon={Trash2} label={`Remove ${server.name}`} tip="Remove" tone="stop" disabled={busy} onClick={() => onRemove(server.name)} />
          </>
        )}
      </div>
    </li>
  );
}

function PluginSettings({ plugin, busy, onSave }: { plugin: PluginReport; busy: boolean; onSave: (values: Record<string, string>) => void }) {
  const [values, setValues] = useState<Record<string, string>>({});
  return (
    <details className="mt-2 text-sm">
      <summary className="cursor-pointer text-ink-300">Settings</summary>
      <div className="mt-2 space-y-2">
        {(plugin.userConfig ?? []).map((field) => (
          <label key={field.key} className="block">
            <span className="mb-1 block text-ink-400">{field.title} · {field.set ? 'set' : 'not set'}</span>
            <input
              className="w-full rounded-md border border-ink-700 bg-ink-900 p-2 text-ink-100"
              type={field.sensitive ? 'password' : field.type === 'number' ? 'number' : 'text'}
              autoComplete="off"
              placeholder={field.set ? 'Leave empty to keep it' : ''}
              value={values[field.key] ?? ''}
              onChange={(event) => setValues({ ...values, [field.key]: event.target.value })}
            />
          </label>
        ))}
        <Button tone="go" busy={busy} disabled={!Object.values(values).some((value) => value !== '')} onClick={() => { onSave(values); setValues({}); }}>
          Save
        </Button>
      </div>
    </details>
  );
}


type RunAction = (name: string | null, action: () => Promise<{ ok: true } | { ok: false; error: string }>, done?: string) => Promise<boolean>;

function warningList(warnings: string[]) {
  return warnings.length ? <ul className="mt-2 list-disc pl-5 text-[13px] text-warn">{warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul> : null;
}

/** Add a plugin from a git address: look the address and optional branch or tag up, show the commit and contents, then install that commit. */
function GitPluginAdd({ busy, run }: { busy: boolean; run: RunAction }) {
  const [url, setUrl] = useState('');
  const [ref, setRef] = useState('');
  const [found, setFound] = useState<GitPluginPreview | null>(null);
  const [listing, setListing] = useState<{ commit: string; plugins: Array<{ name: string; description: string; source: string }> } | null>(null);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const cleanRef = ref.trim() || undefined;

  const look = async () => {
    setLookupError(null);
    setFound(null);
    setListing(null);
    const outcome = await previewGitPlugin(url.trim(), cleanRef);
    if (outcome.ok && outcome.value) setFound(outcome.value);
    else setLookupError(outcome.ok ? 'The address could not be read' : outcome.error);
  };
  const list = async () => {
    setLookupError(null);
    setFound(null);
    const outcome = await listGitMarketplace(url.trim(), cleanRef);
    if (outcome.ok && outcome.value) setListing(outcome.value);
    else setLookupError(outcome.ok ? 'The marketplace could not be read' : outcome.error);
  };

  return (
    <div className="mb-3 space-y-2">
      <label className="block text-sm">
        <span className="mb-1 block text-ink-400">Plugin or marketplace from git (https address)</span>
        <input className={field} value={url} onChange={(event) => { setUrl(event.target.value); setFound(null); setListing(null); }} placeholder="https://example.com/plugin.git" />
      </label>
      <label className="block text-sm">
        <span className="mb-1 block text-ink-400">Branch or tag (optional)</span>
        <input className={field} value={ref} onChange={(event) => setRef(event.target.value)} placeholder="main" />
      </label>
      <div className="flex flex-wrap gap-2">
        <IconButton icon={Search} tone="go" label="Look up this plugin" tip="Look up" busy={busy} disabled={!url.trim()} onClick={() => void look()} />
        <IconButton icon={List} tone="plain" label="List this marketplace" tip="List a marketplace" busy={busy} disabled={!url.trim()} onClick={() => void list()} />
      </div>
      {lookupError && <p className="text-[13px] text-warn">{lookupError}</p>}
      {found && (
        <div className="rounded-md border border-ink-700 p-3 text-sm">
          <p className="font-medium text-ink-100">{found.preview.name} <span className="font-mono text-[13px] text-ink-400">{found.commit.slice(0, 12)}</span></p>
          <p className="mt-1 text-ink-300">{[...found.preview.skills.map((item) => `skill ${item}`), ...found.preview.commands.map((item) => `command ${item}`), ...found.preview.agents.map((item) => `agent ${item}`)].join('; ') || 'Adds no skills, commands or agents.'}</p>
          {warningList(found.preview.warnings)}
          <div className="mt-2">
            <Button tone="go" busy={busy} onClick={() => void run('plugin:git', () => addGitPlugin(url.trim(), found.commit, cleanRef), `Added ${found.preview.name}. Approve it to use it.`).then((ok) => { if (ok) setFound(null); })}>Install this commit</Button>
          </div>
        </div>
      )}
      {listing && (
        <ul className="space-y-2 text-sm">
          {listing.plugins.length === 0 && <li className="text-ink-400">This marketplace lists no folder plugins.</li>}
          {listing.plugins.map((item) => (
            <li key={item.source} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-ink-700 p-2">
              <span><span className="text-ink-100">{item.name}</span> <span className="text-ink-400">{item.description}</span></span>
              <IconButton icon={Plus} tone="go" label={`Add ${item.name}`} tip="Add" busy={busy} onClick={() => void run('plugin:git', () => addMarketplacePlugin(url.trim(), listing.commit, cleanRef, item.source), `Added ${item.name}. Approve it to use it.`)} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** For a plugin added from git: check for an update (showing the difference), then apply the checked commit. */
function GitPluginUpdate({ plugin, run }: { plugin: PluginReport; run: RunAction }) {
  const [checked, setChecked] = useState<GitPluginDiff | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);
  const check = async () => {
    setCheckError(null);
    const outcome = await checkPluginUpdate(plugin.name);
    if (outcome.ok && outcome.value) setChecked(outcome.value);
    else setCheckError(outcome.ok ? 'The update could not be checked' : outcome.error);
  };
  const lines = checked ? (['skills', 'commands', 'agents', 'servers', 'hookEvents'] as const).flatMap((key) => {
    const change = checked.diff[key];
    return [...change.added.map((item) => `${key} added: ${item}`), ...change.removed.map((item) => `${key} removed: ${item}`)];
  }) : [];
  return (
    <div className="mt-2 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-[13px] text-ink-400">{plugin.gitSource?.commit.slice(0, 12)}</span>
        <IconButton icon={RefreshCw} label={`Check ${plugin.name} for an update`} tip="Check for update" tone="plain" onClick={() => void check()} />
        {checked && checked.diff.digestChanged && <IconButton icon={Download} tone="go" label={`Update ${plugin.name}`} tip="Update" onClick={() => void run(`plugin:${plugin.name}`, () => applyPluginUpdate(plugin.name, checked.commit), `Updated ${plugin.name}. It needs approving again.`).then((ok) => { if (ok) setChecked(null); })} />}
      </div>
      {checkError && <p className="mt-1 text-[13px] text-warn">{checkError}</p>}
      {checked && (
        <div className="mt-2">
          <p className="text-ink-300">{checked.diff.digestChanged ? 'The new commit changes the plugin.' : 'The new commit changes nothing this build reads.'}</p>
          {lines.length > 0 && <ul className="mt-1 list-disc pl-5 text-[13px] text-ink-300">{lines.map((line) => <li key={line}>{line}</li>)}</ul>}
          {warningList(checked.warnings)}
        </div>
      )}
    </div>
  );
}

function PluginRow({ plugin, busy, run, onApprove, onSaveOptions }: { plugin: PluginReport; busy: boolean; run: RunAction; onApprove: (approve: boolean) => void; onSaveOptions: (values: Record<string, string>) => void }) {
  const adds = [
    plugin.skills.length ? `${plugin.skills.length} skill${plugin.skills.length === 1 ? '' : 's'}` : '',
    plugin.commands.length ? `${plugin.commands.length} command${plugin.commands.length === 1 ? '' : 's'}` : '',
    plugin.agents.length ? `${plugin.agents.length} agent${plugin.agents.length === 1 ? '' : 's'}` : '',
    plugin.servers.length ? `servers: ${plugin.servers.join(', ')}` : '',
    plugin.hookEvents.length ? `hooks for ${plugin.hookEvents.join(', ')} (run once approved; events this build does not fire never run)` : '',
  ].filter(Boolean);
  return (
    <li className="rounded-md border border-ink-700 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="font-medium text-ink-100">{plugin.name}</p>
          <p className="text-[13px] text-ink-400">{plugin.source === 'user' ? 'Your plugin folder' : 'This project'} · {plugin.approved ? 'Approved' : 'Not approved'}</p>
        </div>
        {plugin.approved
          ? <IconButton icon={PowerOff} tone="plain" label={`Turn off ${plugin.name}`} tip="Turn off" busy={busy} onClick={() => onApprove(false)} />
          : <Button tone="go" busy={busy} onClick={() => onApprove(true)}>Approve</Button>}
      </div>
      <p className="mt-2 text-sm text-ink-300">{adds.length ? `Adds ${adds.join('; ')}.` : 'Adds nothing this build runs.'}</p>
      {plugin.problems.length > 0 && <ul className="mt-2 list-disc pl-5 text-[13px] text-warn">{plugin.problems.map((problem) => <li key={problem}>{problem}</li>)}</ul>}
      {(plugin.userConfig ?? []).length > 0 && <PluginSettings plugin={plugin} busy={busy} onSave={onSaveOptions} />}
      {plugin.gitSource && <GitPluginUpdate plugin={plugin} run={run} />}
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
  const [tab, setTab] = useState<'servers' | 'plugins'>('servers');
  const [addingPlugin, setAddingPlugin] = useState(false);
  const [kind, setKind] = useState<'address' | 'command'>('address');
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const [args, setArgs] = useState('');
  const [token, setToken] = useState('');
  const [plugins, setPlugins] = useState<PluginReport[]>([]);
  const [pluginsError, setPluginsError] = useState<string | null>(null);

  // A plain read starts nothing; the check button starts each approved server now.
  const load = useCallback(async (check = false) => {
    if (!rootPath) return;
    setLoading(true);
    const outcome = check ? await checkToolServers(rootPath) : await fetchToolServers(rootPath);
    const pluginOutcome = await fetchPlugins(rootPath);
    setLoading(false);
    if (pluginOutcome.ok) {
      setPlugins(pluginOutcome.value);
      setPluginsError(null);
    } else {
      setPluginsError(pluginOutcome.error);
    }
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

  const approve = (serverName: string, fingerprint: string) => {
    if (rootPath) void run(serverName, () => approveToolServer(rootPath, serverName, fingerprint), `Approved ${serverName}. The next run can use it.`);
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
      ? { name: trimmedName, url: trimmedValue, ...(token.trim() ? { token: token.trim() } : {}) }
      : { name: trimmedName, command: trimmedValue, args: args.trim() ? args.trim().split(/\s+/) : [] };
    const ok = await run(trimmedName, () => addToolServer(server), `Added ${trimmedName}. Review it here before a run can use it.`);
    if (ok) {
      setName('');
      setValue('');
      setArgs('');
      setToken('');
      setAdding(false);
    }
  };

  if (!rootPath) return <p className="text-sm text-ink-400">Open a project first. Its tool servers are listed here.</p>;

  const servers = list?.servers ?? [];
  const yours = servers.filter((server) => server.scope === 'user');
  const project = servers.filter((server) => server.scope === 'project');

  return (
    <div className="space-y-4 text-sm text-ink-100">
      <div className="flex items-center justify-between gap-2">
        <Segmented label="What to show" as="tabs" value={tab} onChange={setTab} options={[{ id: 'servers', label: 'Servers', count: servers.length }, { id: 'plugins', label: 'Plugins', count: plugins.length }]} />
        <IconButton icon={RefreshCw} label="Check" tip="Check each server now" tone="plain" busy={loading} onClick={() => void load(true)} />
      </div>
      {notice && <p role="status" className="rounded-md border border-ink-700 p-2 text-ink-100">{notice}</p>}
      <ErrorLine message={error} onRetry={list === null ? () => void load() : undefined} className="rounded-md border border-danger p-2" />
      {list?.findings.map((finding) => (
        <p key={finding} className="text-[13px] text-warn">{finding}</p>
      ))}
      {list?.tokenStorage === 'file' && (
        <p className="text-[13px] text-ink-400">Sign-ins are kept in a file only your user can read, because this computer has no Keychain.</p>
      )}

      {tab === 'servers' && (
        <>
          {project.length > 0 && (
            <section aria-labelledby="project-tool-servers">
              <h3 id="project-tool-servers" className="mb-2 font-semibold text-ink-100">This project</h3>
              <p className="mb-2 text-[13px] text-ink-400">Read from this project&apos;s mcp.json. Change them in that file.</p>
              <ul className="space-y-2">
                {project.map((server) => (
                  <ServerRow key={server.name} server={server} busy={busyName === server.name} onApprove={approve} onSignIn={signIn} onSignOut={signOut} onToggle={() => undefined} onRemove={() => undefined} />
                ))}
              </ul>
            </section>
          )}

          <section aria-labelledby="your-tool-servers">
            <h3 id="your-tool-servers" className="mb-2 font-semibold text-ink-100">Your servers</h3>
            {list === null && !error && <p className="text-ink-400">Loading your servers…</p>}
            {list !== null && yours.length === 0 && <p className="text-ink-400">None yet. Add one below.</p>}
            <ul className="space-y-2">
              {yours.map((server) => (
                <ServerRow key={server.name} server={server} busy={busyName === server.name} onApprove={approve} onSignIn={signIn} onSignOut={signOut} onToggle={(serverName, off) => void run(serverName, () => setToolServerOff(serverName, off))} onRemove={(serverName) => void run(serverName, () => removeToolServer(serverName), `Removed ${serverName}.`)} />
              ))}
            </ul>

            {!adding ? (
              <div className="mt-3">
                <IconButton icon={Plus} tone="go" label="Add a server" tip="Add a server" onClick={() => setAdding(true)} />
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
                {kind === 'address' && (
                  <label className="block text-sm">
                    <span className="mb-1 block text-ink-400">Access token (optional), kept as a secret</span>
                    <input className={field} type="password" autoComplete="off" value={token} onChange={(event) => setToken(event.target.value)} />
                  </label>
                )}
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
        </>
      )}

      {tab === 'plugins' && (
        <section aria-labelledby="plugins">
          <h3 id="plugins" className="sr-only">Plugins</h3>
          <p className="mb-2 text-[13px] text-ink-400">Nothing in a plugin is used until you approve it. If its files change, you are asked again.</p>
          <ErrorLine message={pluginsError} onRetry={() => void load()} className="mb-2" />
          {plugins.length === 0 && !pluginsError && <p className="text-ink-400">No plugins in your plugin folder or this project&apos;s.</p>}
          <ul className="space-y-2">
            {plugins.map((plugin) => (
              <PluginRow key={`${plugin.source}-${plugin.name}`} plugin={plugin} busy={busyName === `plugin:${plugin.name}`} run={run} onApprove={(approve) => void run(`plugin:${plugin.name}`, () => setPluginApproval(rootPath ?? '', plugin, approve), approve ? `Approved ${plugin.name}.` : `Turned off ${plugin.name}.`)} onSaveOptions={(values) => void run(`plugin:${plugin.name}`, () => setPluginOptions(rootPath ?? '', plugin.name, values), `Saved the settings for ${plugin.name}.`)} />
            ))}
          </ul>
          <div className="mt-3">
            {addingPlugin ? <GitPluginAdd busy={busyName === 'plugin:git'} run={run} /> : <IconButton icon={Plus} tone="go" label="Add a plugin from git" tip="Add from git" onClick={() => setAddingPlugin(true)} />}
          </div>
        </section>
      )}
    </div>
  );
}
