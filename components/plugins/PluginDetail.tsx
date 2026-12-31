'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Button, Dialog, ErrorLine, Segmented, Switch } from '@/components/ui';
import { field } from '@/components/ui/Field';
import { stageAsk, type AskTarget } from '@/lib/plugins/draft';
import { type ConnectedApp, type Permission, type PluginAction, type PluginAnswer } from '@/lib/plugins/types';
import { choicesFor, PERMISSION_WORDS, searchApps, STATE_TONES, STATE_WORDS, toolGroups, toolWords } from '@/lib/plugins/view';
import { openSignInTab, pointTab } from './openTab';

type Run = (key: string, action: PluginAction) => Promise<PluginAnswer | null>;

const READING: Array<{ id: Permission; label: string }> = [
  { id: 'allow', label: 'By itself' },
  { id: 'ask', label: 'Ask me' },
];
const CHANGES: Array<{ id: Permission; label: string }> = [
  { id: 'ask', label: 'Ask me' },
  { id: 'allow', label: 'By itself' },
];
/** More tools than this get a search. */
const SEARCH_ABOVE = 12;

const SAY: Record<ConnectedApp['state'], string> = {
  connecting: 'Waiting for the sign-in page.',
  on: 'Code and Tic can use it.',
  expired: 'The sign-in ended.',
  failed: 'It did not answer.',
  off: 'No agent sees it.',
};

/** One connected app: its state and the one thing to press, its tries, who may use it, its defaults, its tools, and how to turn it off. */
export function PluginDetail({ app, run, onClose }: { app: ConnectedApp; run: Run; onClose: () => void }) {
  const [toolQuery, setToolQuery] = useState('');
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tries = app.catalogue?.tries ?? [];
  const matching = new Set(searchApps(app.tools.map((tool) => ({ id: tool.name, name: tool.name, purpose: tool.description })), toolQuery).map((tool) => tool.id));
  const groups = toolGroups(app.tools.filter((tool) => matching.has(tool.name)));

  const change = async (key: string, action: PluginAction) => {
    setError(null);
    const answer = await run(key, action);
    if (answer && !answer.ok) setError(answer.says);
    return answer;
  };

  const signInAgain = async () => {
    const tab = openSignInTab();
    const answer = await change(`connect:${app.id}`, { do: 'reconnect', id: app.id });
    if (answer?.ok && answer.open && !pointTab(tab, answer.open)) setError(`Open the sign-in page: ${answer.open}`);
    if (!answer?.ok) tab?.close();
  };

  const ask = (target: AskTarget, text: string) => stageAsk(target, text);

  const removed = async () => {
    const answer = await change(`remove:${app.id}`, { do: 'remove', id: app.id });
    if (answer?.ok) onClose();
  };

  return (
    <Dialog title={app.name} description={app.catalogue?.purpose ?? 'An app you added by address or command.'} onClose={onClose} width={640}>
      <div className="flex flex-col gap-6">
        <section aria-label="State" className="flex flex-col gap-2">
          <p className={`flex items-center gap-2 font-medium ${STATE_TONES[app.state]}`}>
            <span aria-hidden className="inline-block h-2 w-2 rounded-full bg-current" />
            {STATE_WORDS[app.state]}
            <span className="font-normal text-ink-300">{app.says ?? SAY[app.state]}</span>
          </p>
          {app.state === 'expired' && <Button filled tone="go" className="w-fit" onClick={signInAgain}>Sign in again</Button>}
          {app.state === 'failed' && <Button className="w-fit" onClick={() => change(`check:${app.id}`, { do: 'check', id: app.id })}>Check now</Button>}
          {app.state === 'off' && <Button className="w-fit" onClick={() => change(`turn:${app.id}`, { do: 'turn', id: app.id, on: true })}>Turn on</Button>}
          <ErrorLine message={error} />
        </section>

        {tries.length > 0 && (
          <section aria-label="Try asking" className="flex flex-col gap-2">
            <h3 className="text-[13px] font-medium text-ink-300">Try asking</h3>
            {tries.map((text) => (
              <div key={text} className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
                <span className="min-w-0 flex-1 break-words text-ink-200">&ldquo;{text}&rdquo;</span>
                <div className="flex gap-2">
                <Link href="/tic" onClick={() => ask('tic', text)} className="ui-target inline-flex min-h-9 items-center rounded-md border border-ink-600 px-3 text-[13px] text-ink-200 hover:bg-ink-800">
                  Ask in Tic
                </Link>
                <Link href="/code" onClick={() => ask('code', text)} className="ui-target inline-flex min-h-9 items-center rounded-md border border-ink-600 px-3 text-[13px] text-ink-200 hover:bg-ink-800">
                  Ask in Code
                </Link>
                </div>
              </div>
            ))}
          </section>
        )}

        <section aria-label="Who may use it" className="flex flex-col gap-2">
          <h3 className="text-[13px] font-medium text-ink-300">Who may use it</h3>
          <Switch label="Code" checked={app.agents.code} onChange={(on) => change(`agent:${app.id}:code`, { do: 'agent', id: app.id, agent: 'code', on })} />
          <Switch label="Tic" checked={app.agents.tic} onChange={(on) => change(`agent:${app.id}:tic`, { do: 'agent', id: app.id, agent: 'tic', on })} />
        </section>

        <section aria-label="Reading and Changes" className="flex flex-col gap-3">
          <h3 className="text-[13px] font-medium text-ink-300">Reading and Changes</h3>
          <div className="flex flex-col gap-1.5">
            <span className="text-[13px] font-medium text-ink-300">Reading</span>
            <Segmented label="Reading" value={app.defaults.read} options={READING} onChange={(read) => change('defaults', { do: 'defaults', id: app.id, defaults: { read, write: app.defaults.write } })} />
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="text-[13px] font-medium text-ink-300">Changes</span>
            <Segmented label="Changes" value={app.defaults.write} options={CHANGES} onChange={(write) => change('defaults', { do: 'defaults', id: app.id, defaults: { read: app.defaults.read, write } })} />
            {app.defaults.write === 'allow' && <p className="text-[13px] leading-5 text-ink-400">Still asks: deleting, spending, and any change while the chat holds private or outside words.</p>}
          </div>
        </section>

        <section aria-label="Tools" className="flex flex-col gap-3">
          <h3 className="text-[13px] font-medium text-ink-300">Tools</h3>
          {app.tools.length > SEARCH_ABOVE && (
            <label className="flex min-w-0 flex-col gap-1.5 text-[13px] font-medium text-ink-300">
              Search tools
              <input type="search" value={toolQuery} onChange={(event) => setToolQuery(event.target.value)} className={field} />
            </label>
          )}
          {groups.length === 0 && <p className="text-ink-400">No tool matches.</p>}
          {groups.map((group) => (
            <div key={group.kind} className="flex flex-col gap-1">
              <h4 className="text-[13px] font-medium text-ink-400">{group.label}</h4>
              {group.tools.map((tool) => (
                <div key={tool.name} className="flex flex-wrap items-center gap-2 border-b border-ink-800 py-2">
                  <div className="min-w-0 flex-1">
                    <p title={tool.name} className="break-words text-[13px] text-ink-100">{toolWords(tool.name)}</p>
                    <details className="group">
                      <summary className="cursor-pointer list-none truncate text-[13px] text-ink-400 group-open:whitespace-normal">{tool.description}</summary>
                      <p className="pt-1 text-[13px] leading-5 text-ink-300">{tool.description}</p>
                    </details>
                    {tool.alwaysAsks && <p className="text-[13px] text-warn">Always asks</p>}
                  </div>
                  <Segmented
                    label={`${tool.name} permission`}
                    value={tool.permission}
                    options={choicesFor(tool).map((id) => ({ id, label: PERMISSION_WORDS[id] }))}
                    onChange={(permission) => change(`tool:${app.id}:${tool.name}`, { do: 'permission', id: app.id, tool: tool.name, permission })}
                  />
                </div>
              ))}
            </div>
          ))}
        </section>

        <section aria-label="Turn off, sign out or remove" className="flex flex-col gap-3 border-t border-ink-700 pt-4">
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => change(`turn:${app.id}`, { do: 'turn', id: app.id, on: false })}>Turn off</Button>
            <Button onClick={() => change(`signout:${app.id}`, { do: 'disconnect', id: app.id })}>Sign out</Button>
            {!confirmRemove && (
              <Button tone="stop" onClick={() => setConfirmRemove(true)}>
                Remove
              </Button>
            )}
          </div>
          {confirmRemove && (
            <div role="group" aria-label="Confirm remove" className="flex flex-wrap items-center gap-2">
              <p className="text-ink-200">Remove {app.name}? Its tools stop for Code and Tic.</p>
              <Button onClick={() => setConfirmRemove(false)}>Keep it</Button>
              <Button filled tone="stop" onClick={removed}>
                Remove {app.name}
              </Button>
            </div>
          )}
        </section>

        <section aria-label="Advanced" className="border-t border-ink-700 pt-4">
          <details>
            <summary className="cursor-pointer text-[13px] font-medium text-ink-300">Advanced</summary>
            <div className="flex flex-col gap-3 pt-3">
              <div className="flex flex-col gap-1">
                <span className="text-[13px] font-medium text-ink-300">Address</span>
                <code className="break-all font-mono text-[13px] text-ink-200">{app.where}</code>
              </div>
              {app.catalogue?.docs && (
                <a href={app.catalogue.docs} target="_blank" rel="noopener noreferrer" className="w-fit text-accent underline underline-offset-2">
                  Open {app.name}&apos;s docs
                </a>
              )}
              <p className="text-[13px] text-ink-400">{app.catalogue ? 'From the Codoptic list.' : 'Added by address or command.'}</p>
            </div>
          </details>
        </section>
      </div>
    </Dialog>
  );
}
