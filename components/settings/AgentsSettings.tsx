'use client';

import { useState } from 'react';
import { Check, Copy, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { AgentMark } from '@/components/agents/AgentMark';
import { TerminalApprovalSettings } from './TerminalApprovalSettings';
import { AgeNote, WindowMeter } from '@/components/agents/AllowanceMeter';
import { useAgentViews } from '@/components/agents/useAgentViews';
import { Button, IconButton } from '@/components/ui';
import type { AgentView } from '@/lib/agents/outside/overview';
import { AGENT_PAGES } from '@/lib/agents/outside/pages';
import { agentName, OUTSIDE_AGENTS, type OutsideAgentId } from '@/lib/agents/outside/types';

function statusWords(view: AgentView): string {
  if (!view.installed) return 'Not installed';
  if (view.broken) return 'It did not start';
  if (view.signedIn === true) return view.allowance?.plan ? `Signed in · ${view.allowance.plan} plan` : 'Signed in';
  if (view.signedIn === false) return 'Not signed in';
  return 'The program does not say whether it is signed in';
}

function AgentSection({ id, view, now, checking, recheck, remove }: { id: OutsideAgentId; view: AgentView; now: number; checking: boolean; recheck: () => Promise<void>; remove?: () => void }) {
  const name = agentName(id);
  const [copied, setCopied] = useState(false);
  const command = view.signInCommand;
  // One that cannot say is offered the sign-in only when its command is known.
  const needsSignIn = view.installed && !view.broken && (view.signedIn === false || (view.signedIn === null && Boolean(command)));

  const copy = async () => {
    if (!command) return;
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <section aria-labelledby={`agent-${id}-heading`} className="space-y-3 border-t border-ink-700 pt-4 first:border-t-0 first:pt-0">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <AgentMark agent={id} size={18} />
        <h3 id={`agent-${id}-heading`} className="text-sm font-medium text-ink-100">{name}</h3>
        {view.version ? <span className="text-[13px] text-ink-400">Version {view.version}</span> : null}
        {remove ? <span className="ml-auto"><IconButton icon={Trash2} tone="stop" label={`Remove ${name} from the list`} tip="Remove" onClick={remove} /></span> : null}
      </div>
      <p className="text-[13px] leading-5 text-ink-300">{statusWords(view)}</p>
      {view.problem ? <p className="text-[13px] leading-5 text-ink-400">{view.problem}</p> : null}

      {needsSignIn && command ? (
        <div className="space-y-1.5">
          <p className="text-[13px] leading-5 text-ink-300">Sign in inside {name}. Run this in Terminal:</p>
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 break-all rounded-md bg-ink-900 px-2 py-1.5 font-mono text-[13px] text-ink-100">{command}</code>
            <IconButton icon={copied ? Check : Copy} label={`Copy the sign-in command for ${name}`} tip={copied ? 'Copied' : 'Copy'} onClick={() => void copy()} />
          </div>
        </div>
      ) : null}
      {needsSignIn ? (
        <Button tone="go" busy={checking} disabled={checking} onClick={() => void recheck()}>I signed in</Button>
      ) : view.broken || !view.installed ? (
        <IconButton icon={RefreshCw} tone="go" busy={checking} disabled={checking} label="Check again" tip="Ask the programs again" onClick={() => void recheck()} />
      ) : null}

      {view.allowance ? (
        <div className="space-y-2">
          {view.allowance.windows.map((window) => <WindowMeter key={window.name} window={window} now={now} />)}
          <AgeNote readAt={view.allowance.readAt} now={now} />
        </div>
      ) : null}
    </section>
  );
}

const FIELD = 'min-h-9 w-full min-w-0 rounded-md border border-ink-700 bg-ink-900 px-2.5 text-sm text-ink-100 placeholder:text-ink-500';

/** Any other agent that speaks the Agent Client Protocol, by the command that starts it. */
function AddAgent({ onAdd }: { onAdd: (agent: { name: string; command: string }) => Promise<string | null> }) {
  const [name, setName] = useState('');
  const [command, setCommand] = useState('');
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const add = async () => {
    setBusy(true);
    const problem = await onAdd({ name: name.trim(), command: command.trim() });
    setBusy(false);
    setSaid(problem);
    if (problem) return;
    setName('');
    setCommand('');
  };
  return (
    <form aria-labelledby="add-agent-heading" className="space-y-3 border-t border-ink-700 pt-4" onSubmit={(event) => { event.preventDefault(); void add(); }}>
      <div>
        <h3 id="add-agent-heading" className="text-sm font-medium text-ink-100">Add another agent</h3>
        <p className="text-[13px] leading-5 text-ink-400">Any that speaks the Agent Client Protocol. Codoptic runs this command on your Mac.</p>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex min-w-[8rem] flex-1 flex-col gap-1 text-[13px] text-ink-300">Name<input className={FIELD} value={name} maxLength={60} placeholder="My agent" onChange={(event) => setName(event.target.value)} /></label>
        <label className="flex min-w-[12rem] flex-[2] flex-col gap-1 text-[13px] text-ink-300">Command<input className={`${FIELD} font-mono`} value={command} maxLength={1_000} spellCheck={false} autoCapitalize="off" autoCorrect="off" placeholder="my-agent acp" onChange={(event) => setCommand(event.target.value)} /></label>
        <Button type="submit" tone="go" icon={Plus} busy={busy} disabled={busy || !name.trim() || !command.trim()}>Add</Button>
      </div>
      {said ? <p role="alert" className="text-[13px] leading-5 text-danger">{said}</p> : null}
    </form>
  );
}

/** The other agents on this Mac: signed in or not, and how much of each plan is left. Codoptic never sees a sign-in. */
export function AgentsSettings() {
  const { views, checking, failed, recheck, change } = useAgentViews();
  const [said, setSaid] = useState<string | null>(null);
  const now = Date.now();
  const own = (id: string) => id.startsWith('own:');
  // One the person added stays on the page even when its program is missing, so it can be removed.
  const here = (views ?? []).filter((view) => view.installed || own(view.id));
  const missing = OUTSIDE_AGENTS.filter((id) => views?.some((view) => view.id === id && !view.installed));
  return (
    <div className="space-y-5">
      <p className="text-[13px] leading-5 text-ink-300">These programs run on your own plans. Codoptic never sees your sign-in. Full Access covers them too.</p>
      <TerminalApprovalSettings />
      {failed ? (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-[13px] leading-5 text-danger">Codoptic could not check the programs.</p>
          <IconButton icon={RefreshCw} tone="go" busy={checking} disabled={checking} label="Check again" tip="Ask the programs again" onClick={() => void recheck()} />
        </div>
      ) : null}
      {!views && !failed ? <p className="text-[13px] leading-5 text-ink-400">Checking the programs. This can take a few seconds.</p> : null}
      {here.map((view) => (
        <AgentSection key={view.id} id={view.id} view={view} now={now} checking={checking} recheck={recheck} remove={own(view.id) ? () => void change({ remove: view.id }).then(setSaid) : undefined} />
      ))}
      {said ? <p role="alert" className="text-[13px] leading-5 text-danger">{said}</p> : null}
      {missing.length ? (
        <section aria-labelledby="missing-agents-heading" className="space-y-2 border-t border-ink-700 pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 id="missing-agents-heading" className="text-sm font-medium text-ink-100">Not on this Mac</h3>
            <IconButton icon={RefreshCw} tone="go" busy={checking} disabled={checking} label="Check again" tip="Ask the programs again" onClick={() => void recheck()} />
          </div>
          <ul className="flex flex-wrap gap-x-1 gap-y-1">
            {missing.map((id) => (
              <li key={id}>
                <a href={AGENT_PAGES[id]} target="_blank" rel="noreferrer" title={`How to install ${agentName(id)}`} className="ui-row inline-flex min-h-9 items-center gap-2 rounded-lg px-2 text-[13px] text-ink-300 hover:bg-ink-800">
                  <AgentMark agent={id} size={16} />
                  {agentName(id)}
                </a>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {views ? <AddAgent onAdd={(agent) => change({ add: agent })} /> : null}
      <p className="text-[13px] leading-5 text-ink-400">
        Token budgets are in <a href="#budgets" className="text-accent underline-offset-2 hover:underline">Budgets</a>.
      </p>
    </div>
  );
}
