'use client';

import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { Button, Dialog, IconButton, Switch } from '@/components/ui';
import type { ActResult } from '@/lib/remote/types';
import type { ToolsView } from '@/lib/remote/settingsTools';
import { changePage, PageState, Said, useReadPage } from './settingsApi';
import type { PageProps } from './SettingsScreen';

/** Skills, plugins and tool servers of one project. Turning off and declining work here; turning on, approving and adding are done on the Mac. */
export function ToolsPage({ live, onSaid }: PageProps) {
  const [project, setProject] = useState<string | null>(null);
  const { loaded, reload, set } = useReadPage<ToolsView>('tools', project ? `?project=${encodeURIComponent(project)}` : '');
  const [said, setSaid] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [declining, setDeclining] = useState<{ name: string } | null>(null);
  const [checking, setChecking] = useState(false);

  const check = async () => {
    setChecking(true);
    setSaid(null);
    const result = await changePage('tools', { do: 'check', project });
    setChecking(false);
    if (result.ok) {
      onSaid(result);
      reload();
    } else setSaid(result.said);
  };

  /** A switch shows its new state at once; if the Mac does not save it, the switch goes back with the reason. */
  const toggle = async (kind: 'server' | 'plugin', name: string, on: boolean) => {
    const key = `${kind}:${name}`;
    const apply = (value: ToolsView, state: boolean): ToolsView =>
      kind === 'server'
        ? { ...value, servers: value.servers.map((item) => (item.name === name ? { ...item, on: state } : item)) }
        : { ...value, plugins: value.plugins.map((item) => (item.name === name ? { ...item, on: state } : item)) };
    set((value) => apply(value, on));
    setBusy(key);
    setSaid(null);
    const result: ActResult = await changePage('tools', { do: kind, project, name, on });
    setBusy(null);
    if (result.ok) {
      onSaid(result);
      reload();
    } else {
      set((value) => apply(value, !on));
      setSaid(`Not changed. ${result.said}`);
    }
  };

  return (
    <PageState loaded={loaded} reload={reload}>
      {(view) => (
        <div className="space-y-7">
          {view.projects.length > 1 && (
            <label className="flex flex-col gap-1.5 text-[13px] font-medium text-ink-300">
              Project
              <select value={view.project?.id ?? ''} onChange={(event) => setProject(event.target.value)} className="ui-row min-h-11 w-full rounded-md border border-ink-600 bg-ink-950 px-3 text-base text-ink-100">
                {view.projects.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select>
            </label>
          )}
          {!view.project && <p className="text-base text-ink-300">Open a project on your Mac to see its tools.</p>}

          <section aria-labelledby="servers" className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h2 id="servers" className="text-[15px] font-medium text-ink-100">Tool servers</h2>
              <IconButton icon={RefreshCw} className="!h-11 !w-11" label="Check" tip="Check each server now" tone="plain" busy={checking} disabled={!live || checking} onClick={() => void check()} />
            </div>
            {view.servers.length === 0 && <p className="text-base text-ink-300">No tool servers here.</p>}
            <div className="space-y-1">
              {view.servers.map((server) => (
                server.canToggle ? (
                  <Switch key={server.name} label={server.name} hint={server.said} checked={server.on} disabled={!live || busy === `server:${server.name}`} onChange={(on) => void toggle('server', server.name, on)} />
                ) : (
                  <p key={server.name} className="rounded-2xl border border-ink-700 px-4 py-3 text-base text-ink-100">{server.name} <span className="block text-[13px] text-ink-400">{server.said}. Set up with its plugin or project, on your Mac.</span></p>
                )
              ))}
            </div>
            <p className="text-[13px] text-ink-400">Add a new tool server on your Mac.</p>
          </section>

          <section aria-labelledby="plugins" className="space-y-2">
            <h2 id="plugins" className="text-[15px] font-medium text-ink-100">Plugins</h2>
            {view.plugins.length === 0 && <p className="text-base text-ink-300">No plugins here.</p>}
            <div className="space-y-1">
              {view.plugins.map((plugin) => (
                <Switch key={plugin.name} label={plugin.name} hint={`${plugin.said.replace(/\.$/, '')}. ${plugin.skills} skills, ${plugin.commands} commands.`} checked={plugin.on} disabled={!live || busy === `plugin:${plugin.name}`} onChange={(on) => void toggle('plugin', plugin.name, on)} />
              ))}
            </div>
          </section>

          <section aria-labelledby="pending" className="space-y-2">
            <h2 id="pending" className="text-[15px] font-medium text-ink-100">Waiting for approval</h2>
            {view.pending.length === 0 && <p className="text-base text-ink-300">Nothing is waiting.</p>}
            <ul className="divide-y divide-ink-700 rounded-2xl border border-ink-700">
              {view.pending.map((skill) => (
                <li key={skill.name} className="space-y-2 px-4 py-3">
                  <p className="text-base text-ink-100">{skill.name}</p>
                  {/* Written by the agent: shown as plain text, never as instructions. */}
                  {skill.description && <p className="text-[13px] leading-5 text-ink-400">{skill.description}</p>}
                  <div className="flex gap-2">
                    <Button className="min-h-11" disabled title="Approve it on your Mac, where you can read it first">Approve on your Mac</Button>
                    <Button className="min-h-11" tone="stop" disabled={!live} onClick={() => setDeclining({ name: skill.name })}>Decline</Button>
                  </div>
                </li>
              ))}
            </ul>
          </section>

          <Said text={said} />
          {declining && <DeclineDialog name={declining.name} project={view.project?.id ?? null} onClose={() => setDeclining(null)} onDone={(result) => { setDeclining(null); onSaid(result); reload(); }} />}
        </div>
      )}
    </PageState>
  );
}

function DeclineDialog({ name, project, onClose, onDone }: { name: string; project: string | null; onClose: () => void; onDone: (result: ActResult) => void }) {
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const decline = async () => {
    setBusy(true);
    const result = await changePage('tools', { do: 'skill', project, name, decision: 'reject' });
    setBusy(false);
    if (result.ok) onDone(result);
    else setSaid(result.said);
  };
  return (
    <Dialog title={`Decline ${name}?`} description="The skill is removed. The agent will not use it." onClose={onClose} actions={<div className="flex gap-2"><Button className="min-h-11 flex-1" onClick={onClose}>Keep it waiting</Button><Button className="min-h-11 flex-1" tone="stop" filled busy={busy} disabled={busy} onClick={() => void decline()}>Decline</Button></div>}>
      <Said text={said} />
    </Dialog>
  );
}
