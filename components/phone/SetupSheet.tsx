'use client';

import { effortLabel, effortChoices, fitEffort, type EffortLevel } from '@/lib/agent/providers/effort';
import { Check, ListChecks, MessageCircleQuestion, SquareCode, type LucideIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { planWords } from '@/components/agents/AllowanceMeter';
import { AgentMark } from '@/components/agents/AgentMark';
import { Dialog, Segmented } from '@/components/ui';
import type { AgentView } from '@/lib/agents/outside/overview';
import { agentName, type OutsideAgentId } from '@/lib/agents/outside/types';
import { servedBy, shortModelName } from '@/lib/models/names';
import { PHONE_MODELS } from '@/lib/remote/options';

export type Mode = 'code' | 'plan' | 'ask';
/** What the person chose last, so the next session starts the same way. */
/** `effort` is set only when the person picks it on this phone; unset, the Mac's default applies (usePhoneEffortDefault). */
export interface Setup { mode: Mode; model: string; effort?: EffortLevel }

/** The Mac's default effort for phone sessions, as Settings holds it. Off until it has loaded. */
export function usePhoneEffortDefault(): EffortLevel {
  const [level, setLevel] = useState<EffortLevel>('off');
  useEffect(() => {
    let live = true;
    fetch('/api/phone/settings/models', { cache: 'no-store' })
      .then((answer) => (answer.ok ? answer.json() : null))
      .then((value: { defaults?: { effort?: EffortLevel } } | null) => { if (live && value?.defaults?.effort) setLevel(value.defaults.effort); }, () => undefined);
    return () => { live = false; };
  }, []);
  return level;
}
export type Effort = 'low' | 'medium' | 'high';
/** Another agent on this Mac that does the work, with its own model and effort. Null stands for Codoptic's own agent. */
export interface AgentPick { id: OutsideAgentId; model?: string; effort?: Effort }

export const MODES: ReadonlyArray<{ id: Mode; label: string; icon: LucideIcon; hint: string }> = [
  { id: 'code', label: 'Code', icon: SquareCode, hint: 'Changes files and runs commands.' },
  { id: 'plan', label: 'Plan', icon: ListChecks, hint: 'Writes a plan for you to approve first.' },
  { id: 'ask', label: 'Ask', icon: MessageCircleQuestion, hint: 'Reads and answers. No files change.' },
];
export const ROW = 'flex min-h-[52px] w-full items-center gap-3 rounded-xl px-3 text-left active:bg-ink-800 disabled:opacity-50';
export const shortModel = shortModelName;

/** A program can be chosen only when it is installed and signed in. Null means the program is not known yet. */
export const agentReady = (view: AgentView | undefined): boolean => Boolean(view?.installed && view.signedIn !== false);

/** The Mac's agent list, asked once when `on` turns true. It is a few seconds on the first answer, so nothing waits for it. */
export function useAgents(on: boolean): AgentView[] | null {
  const [agents, setAgents] = useState<AgentView[] | null>(null);
  const known = agents !== null;
  useEffect(() => {
    if (!on || known) return;
    let live = true;
    void fetch('/api/phone/agents').then((answer) => (answer.ok ? answer.json() : Promise.reject(new Error('agents'))) as Promise<{ agents: AgentView[] }>).then(
      (value) => { if (live) setAgents(value.agents); },
      () => { if (live) setAgents([]); },
    );
    return () => { live = false; };
  }, [on, known]);
  return agents;
}

export function ModeList({ mode, onMode }: { mode: Mode; onMode: (mode: Mode) => void }) {
  return <ul className="-mx-2">{MODES.map((item) => <li key={item.id}><button type="button" aria-pressed={mode === item.id} onClick={() => onMode(item.id)} className={ROW}><item.icon size={20} aria-hidden className={`shrink-0 ${mode === item.id ? 'text-accent' : 'text-ink-400'}`} /><span className="min-w-0 flex-1"><span className="block text-base leading-6 text-ink-100">{item.label}</span><span className="block text-[13px] leading-5 text-ink-400">{item.hint}</span></span>{mode === item.id && <Check size={20} aria-hidden className="shrink-0 text-accent" />}</button></li>)}</ul>;
}

/** Codoptic's own agent first, then each other one installed on the Mac. One that is not signed in cannot be chosen. */
export function AgentList({ agents, chosen, onChoose }: { agents: AgentView[] | null; chosen: OutsideAgentId | null; onChoose: (id: OutsideAgentId | null) => void }) {
  return (
    <ul className="-mx-2">
      <li><button type="button" aria-pressed={chosen === null} onClick={() => onChoose(null)} className={ROW}><AgentMark agent="codoptic" size={20} /><span className="min-w-0 flex-1"><span className="block text-base leading-6 text-ink-100">Codoptic</span><span className="block text-[13px] leading-5 text-ink-400">Its own models and thinking</span></span>{chosen === null && <Check size={20} aria-hidden className="shrink-0 text-accent" />}</button></li>
      {agents === null && <li className="px-2 py-3 text-sm leading-5 text-ink-400">Looking for other agents on your Mac…</li>}
      {(agents ?? []).filter((item) => item.installed || item.id === chosen).map((view) => {
        const { id } = view;
        const ready = agentReady(view);
        const on = chosen === id;
        const hint = ready ? planWords(view.allowance, Date.now()) : 'Sign in on the Mac';
        return (
          <li key={id}><button type="button" aria-pressed={on} disabled={!ready} onClick={() => onChoose(id)} className={ROW}>
            <AgentMark agent={id} size={20} className={ready ? '' : 'opacity-50'} />
            <span className="min-w-0 flex-1"><span className="block text-base leading-6 text-ink-100">{agentName(id)}</span>{hint && <span className="block text-[13px] leading-5 text-ink-400">{hint}</span>}</span>
            {on && <Check size={20} aria-hidden className="shrink-0 text-accent" />}
          </button></li>
        );
      })}
    </ul>
  );
}

const EFFORTS = [{ id: 'default', label: 'Default' }, { id: 'low', label: 'Low' }, { id: 'medium', label: 'Medium' }, { id: 'high', label: 'High' }] as const;

/** The chosen agent's own models, its default first, and its effort. Codoptic's model and thinking do not show here. */
export function AgentModelList({ view, model, effort, onChange }: { view: AgentView; model?: string; effort?: Effort; onChange: (next: { model?: string; effort?: Effort }) => void }) {
  const [typed, setTyped] = useState('');
  const words = typed.trim().toLowerCase();
  const models = view.models.filter((item) => `${item.name} ${item.id}`.toLowerCase().includes(words));
  return (
    <div className="space-y-4">
      <Segmented label="Effort" value={effort ?? 'default'} options={EFFORTS} onChange={(value) => onChange({ model, effort: value === 'default' ? undefined : value })} className="w-full" />
      {view.models.length > 8 && <input type="search" aria-label="Find a model" placeholder="Find a model" value={typed} onChange={(event) => setTyped(event.target.value)} autoCapitalize="off" autoCorrect="off" className="min-h-11 w-full rounded-lg border border-ink-700 bg-ink-900 px-3 text-base text-ink-100 placeholder:text-ink-500" />}
      {words && !models.length && <p role="status" className="text-sm leading-5 text-ink-400">No model with that name.</p>}
      <ul className="-mx-2 border-t border-ink-700 pt-2">
        {[...(words ? [] : [{ id: '', name: 'Default' }]), ...models].map((item) => (
          <li key={item.id || 'default'}><button type="button" aria-pressed={(model ?? '') === item.id} onClick={() => onChange({ model: item.id || undefined, effort })} className={ROW}>
            <span className="min-w-0 flex-1 truncate text-base text-ink-100">{item.id ? shortModel(item.name || item.id) : 'Default'}{!item.id && <span className="ml-2 text-sm text-ink-400">{view.name} default</span>}</span>
            {(model ?? '') === item.id && <Check size={20} aria-hidden className="shrink-0 text-accent" />}
          </button></li>
        ))}
      </ul>
    </div>
  );
}

/** `first` is what a blank model means here: the Mac's default, or what the session already uses. */
export function ModelList({ setup, first, hint, onChange, onChosen }: { setup: Pick<Setup, 'model' | 'effort'>; first: string; hint: string; onChange: (next: Partial<Setup>) => void; onChosen: () => void }) {
  // Only the levels this model takes (effortChoices); a model with no effort setting shows none. Unset, it shows the Mac's default.
  const macEffort = usePhoneEffortDefault();
  const shown = setup.effort ?? macEffort;
  const choices = effortChoices('freerouter', setup.model);
  const options = choices.map((id) => ({ id, label: effortLabel(id, 'freerouter', setup.model) }));
  return (
    <div className="space-y-4">
      {choices.length > 0 && <Segmented label="Effort" value={fitEffort(shown, choices) ?? choices[0]!} options={options} onChange={(effort) => onChange({ effort })} className="w-full" />}
      <ul className="-mx-2 border-t border-ink-700 pt-2">{['', ...PHONE_MODELS].map((item) => <li key={item}><button type="button" aria-pressed={setup.model === item} onClick={() => { onChange({ model: item }); onChosen(); }} className={ROW}><span className="min-w-0 flex-1 truncate text-base text-ink-100">{item ? shortModel(item) : first}{(item ? servedBy(item, PHONE_MODELS) : hint) && <span className="ml-2 text-sm text-ink-400">{item ? servedBy(item, PHONE_MODELS) : hint}</span>}</span>{setup.model === item && <Check size={20} aria-hidden className="shrink-0 text-accent" />}</button></li>)}</ul>
    </div>
  );
}

/** Mode, model and thinking for what is sent next in an open session. With `onAgent`, also the agent for code. */
export function SessionSetup({ setup, model, agents, agent, onAgent, onChange, onClose }: { setup: Setup; model?: string; agents?: AgentView[] | null; agent?: AgentPick | null; onAgent?: (next: AgentPick | null) => void; onChange: (next: Partial<Setup>) => void; onClose: () => void }) {
  const view = agent ? agents?.find((item) => item.id === agent.id) : undefined;
  const codeMode = setup.mode === 'code';
  return (
    <Dialog title="How it works from here" onClose={onClose}>
      <div className="space-y-4">
        <ModeList mode={setup.mode} onMode={(mode) => onChange({ mode })} />
        {onAgent && codeMode && (
          <div className="border-t border-ink-700 pt-4">
            <AgentList agents={agents ?? null} chosen={agent?.id ?? null} onChoose={(id) => onAgent(id ? { id } : null)} />
          </div>
        )}
        <div className="border-t border-ink-700 pt-4">
          {agent && codeMode ? (
            view && <AgentModelList view={view} model={agent.model} effort={agent.effort} onChange={(next) => onAgent?.({ id: agent.id, ...next })} />
          ) : (
            <ModelList setup={setup} first={model ? shortModel(model) : 'Same model'} hint="as now" onChange={onChange} onChosen={() => undefined} />
          )}
        </div>
      </div>
    </Dialog>
  );
}
