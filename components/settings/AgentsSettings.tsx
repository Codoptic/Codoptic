'use client';

import { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { AgentMark } from '@/components/agents/AgentMark';
import { AgeNote, WindowMeter } from '@/components/agents/AllowanceMeter';
import { useAgentViews } from '@/components/agents/useAgentViews';
import { Button, IconButton } from '@/components/ui';
import type { AgentView } from '@/lib/agents/outside/overview';
import { AGENT_NAMES, OUTSIDE_AGENTS, type OutsideAgentId } from '@/lib/agents/outside/types';

function statusWords(view: AgentView | undefined): string {
  if (!view) return 'Checking…';
  if (!view.installed) return 'Not installed';
  if (view.signedIn === true) return 'Signed in';
  if (view.signedIn === false) return 'Not signed in';
  return 'The program does not say whether it is signed in';
}

function AgentSection({ id, view, now, checking, recheck }: { id: OutsideAgentId; view: AgentView | undefined; now: number; checking: boolean; recheck: () => Promise<void> }) {
  const name = AGENT_NAMES[id];
  const [copied, setCopied] = useState(false);
  const command = view?.signInCommand;
  const needsSignIn = view ? view.installed && view.signedIn !== true : false;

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
        {view?.version ? <span className="text-[13px] text-ink-400">Version {view.version}</span> : null}
      </div>
      <p className="text-[13px] leading-5 text-ink-300">{statusWords(view)}</p>
      {view?.problem ? <p className="text-[13px] leading-5 text-ink-400">{view.problem}</p> : null}

      {needsSignIn && command ? (
        <div className="space-y-1.5">
          <p className="text-[13px] leading-5 text-ink-300">Sign in inside {name}. Run this in Terminal:</p>
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 break-all rounded-md bg-ink-900 px-2 py-1.5 font-mono text-[13px] text-ink-100">{command}</code>
            <IconButton icon={copied ? Check : Copy} label={`Copy the sign-in command for ${name}`} tip={copied ? 'Copied' : 'Copy'} onClick={() => void copy()} />
          </div>
        </div>
      ) : null}
      {view && !view.installed ? <p className="text-[13px] leading-5 text-ink-300">Install {name} on this Mac, then check again.</p> : null}
      {needsSignIn || (view && !view.installed) ? (
        <Button tone="go" busy={checking} disabled={checking} onClick={() => void recheck()}>
          {needsSignIn ? 'I signed in' : 'Check again'}
        </Button>
      ) : null}

      {view?.allowance ? (
        <div className="space-y-2">
          <p className="text-[13px] leading-5 text-ink-300">{view.allowance.plan ? `Plan: ${view.allowance.plan}` : 'The program does not name its plan.'}</p>
          {view.allowance.windows.length ? (
            view.allowance.windows.map((window) => <WindowMeter key={window.name} window={window} now={now} />)
          ) : (
            <p className="text-[13px] leading-5 text-ink-400">The program reports no limit windows.</p>
          )}
          <AgeNote readAt={view.allowance.readAt} now={now} />
        </div>
      ) : view ? (
        <p className="text-[13px] leading-5 text-ink-400">The program reports no plan allowance.</p>
      ) : null}
    </section>
  );
}

/** The other agents on this Mac: installed or not, signed in or not, and how much of each plan is left. Codoptic never sees a sign-in. */
export function AgentsSettings() {
  const { views, checking, failed, recheck } = useAgentViews();
  const now = Date.now();
  return (
    <div className="space-y-5">
      <p className="text-[13px] leading-5 text-ink-300">These programs run on your own plans. Codoptic never sees your sign-in. Full Access covers them too.</p>
      {failed ? (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-[13px] leading-5 text-danger">Codoptic could not check the programs.</p>
          <Button busy={checking} disabled={checking} onClick={() => void recheck()}>Check again</Button>
        </div>
      ) : null}
      {!views && !failed ? <p className="text-[13px] leading-5 text-ink-400">Checking the programs. This can take a few seconds.</p> : null}
      {OUTSIDE_AGENTS.map((id) => (
        <AgentSection key={id} id={id} view={views?.find((item) => item.id === id)} now={now} checking={checking} recheck={recheck} />
      ))}
      <p className="text-[13px] leading-5 text-ink-400">
        Token budgets are in <a href="#budgets" className="text-accent underline-offset-2 hover:underline">Budgets</a>.
      </p>
    </div>
  );
}
