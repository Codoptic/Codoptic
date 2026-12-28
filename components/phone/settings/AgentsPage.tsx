'use client';

import { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { AgentMark } from '@/components/agents/AgentMark';
import { IconButton } from '@/components/ui';
import type { AgentView } from '@/lib/agents/outside/overview';
import type { AllowanceWindow } from '@/lib/agents/outside/types';
import { agentName } from '@/lib/agents/outside/types';
import { PageState, type Loaded } from './settingsApi';
import type { PageProps } from './SettingsScreen';

/** The other agents on the Mac: whether each can be used, and how much of its plan is left. Read only: signing in stays on the Mac. */
export function AgentsPage({ live }: PageProps) {
  const [loaded, setLoaded] = useState<Loaded<AgentView[]>>({ state: 'loading' });
  const [busy, setBusy] = useState(false);
  const ask = useCallback(async (again: boolean) => {
    setBusy(true);
    try {
      const answer = await fetch(`/api/phone/agents${again ? '?again=1' : ''}`, { cache: 'no-store' });
      const value = (await answer.json().catch(() => null)) as { agents?: AgentView[]; error?: { message?: string } } | null;
      if (answer.status === 401) {
        location.reload();
        return;
      }
      setLoaded(answer.ok && value?.agents ? { state: 'ready', value: value.agents } : { state: 'failed', said: value?.error?.message ?? 'Your Mac did not answer.' });
    } catch {
      setLoaded({ state: 'failed', said: 'No answer from your Mac. Check the connection and try again.' });
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => { void ask(false); }, [ask]);
  const reload = useCallback(() => { setLoaded({ state: 'loading' }); void ask(true); }, [ask]);

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm leading-5 text-ink-400">Asked on your Mac. The first answer can take a few seconds.</p>
        <IconButton icon={RefreshCw} className="!h-11 !w-11 shrink-0" disabled={!live || busy} busy={busy} onClick={reload} label="Ask again" tip="Ask the Mac again" />
      </div>
      <PageState loaded={loaded} reload={reload}>
        {(agents) => (
          <div className="space-y-7">
            {agents.filter((agent) => agent.installed).map((agent) => <AgentCard key={agent.id} agent={agent} />)}
            {agents.some((agent) => !agent.installed) && <p className="text-sm leading-5 text-ink-400">Also works with {new Intl.ListFormat('en-AU').format(agents.filter((agent) => !agent.installed).map((agent) => agentName(agent.id)))}, once installed on your Mac.</p>}
          </div>
        )}
      </PageState>
    </div>
  );
}

function stateOf(agent: AgentView): { text: string; tone: string } {
  if (agent.signedIn === false) return { text: 'Signed out. Sign in on the Mac.', tone: 'text-warn' };
  if (agent.signedIn === null) return { text: 'Installed. Sign-in not known.', tone: 'text-ink-300' };
  return { text: 'Ready', tone: 'text-ink-300' };
}

function AgentCard({ agent }: { agent: AgentView }) {
  const state = stateOf(agent);
  const windows = agent.allowance?.windows ?? [];
  return (
    <section aria-labelledby={`agent-${agent.id}`} className="space-y-3">
      <div className="flex items-center gap-2.5">
        <AgentMark agent={agent.id} size={20} />
        <h2 id={`agent-${agent.id}`} className="min-w-0 flex-1 text-[15px] font-medium text-ink-100">{agentName(agent.id)}{agent.allowance?.plan && <span className="ml-2 text-sm font-normal text-ink-400">{agent.allowance.plan}</span>}</h2>
      </div>
      <p className={`text-sm leading-5 ${state.tone}`}>{state.text}</p>
      {agent.problem && <p className="text-sm leading-5 text-ink-300">{agent.problem}</p>}
      {windows.map((item) => <Meter key={item.name} agent={agentName(agent.id)} window={item} />)}
      {agent.allowance?.credit && <p className="text-sm leading-5 text-ink-300">Credit left: {agent.allowance.credit}</p>}
      {agent.allowance && <p className="text-[13px] leading-5 text-ink-500">Read {when(agent.allowance.readAt)}</p>}
    </section>
  );
}

function Meter({ agent, window: item }: { agent: string; window: AllowanceWindow }) {
  const used = Math.max(0, Math.min(100, Math.round(item.usedPercent)));
  const bar = used >= 90 ? 'bg-danger' : used >= 75 ? 'bg-warn' : 'bg-accent';
  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="text-ink-100">{item.name}</span>
        <span className="tabular-nums text-ink-300">{used}% used</span>
      </div>
      <div role="meter" aria-label={`${agent} ${item.name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={used} className="h-2 w-full overflow-hidden rounded-full bg-ink-800">
        <div className={`h-full rounded-full ${bar}`} style={{ width: `${used}%` }} />
      </div>
      {item.resetsAt !== undefined && <p className="text-[13px] leading-5 text-ink-400">Starts again {when(item.resetsAt)}</p>}
    </div>
  );
}

const when = (at: number): string => new Date(at).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
