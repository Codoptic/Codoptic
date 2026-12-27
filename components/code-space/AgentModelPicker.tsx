'use client';

import { ChevronDown, Cpu, Settings } from 'lucide-react';
import type { AgentView } from '@/lib/agents/outside/overview';
import { Menu, type MenuItem } from '@/components/ui';
import type { AgentChoice } from './agentChoice';

const EFFORTS: Array<{ value: AgentChoice['effort']; label: string; hint?: string }> = [
  { value: undefined, label: 'Default effort', hint: 'The agent’s own choice' },
  { value: 'low', label: 'Low effort' },
  { value: 'medium', label: 'Medium effort' },
  { value: 'high', label: 'High effort' },
];

export interface AgentModelPickerProps {
  agent: AgentChoice;
  /** The agent's entry in the list, when it has been read. */
  view: AgentView | undefined;
  locked: boolean;
  onChange: (next: AgentChoice) => void;
  onOpenSettings: () => void;
}

/** The chosen agent's own models, the first being its default, and its effort. Replaces Codoptic's model picker for this conversation. */
export function AgentModelPicker({ agent, view, locked, onChange, onOpenSettings }: AgentModelPickerProps) {
  const models = view?.models ?? [];
  const current = agent.model ?? models[0]?.id;
  const currentName = models.find((item) => item.id === current)?.name ?? current ?? (view ? 'Its default model' : 'Checking…');

  const items: MenuItem[] = [
    ...models.map((model, index): MenuItem => ({
      id: `model:${model.id}`,
      label: model.name,
      hint: index === 0 ? 'Its default' : undefined,
      icon: Cpu,
      checked: model.id === current,
      onSelect: () => onChange({ ...agent, model: model.id }),
    })),
    ...EFFORTS.map((item, index): MenuItem => ({
      id: `effort:${item.value ?? 'default'}`,
      label: item.label,
      hint: item.hint,
      checked: agent.effort === item.value,
      separated: index === 0 && models.length > 0,
      onSelect: () => onChange({ ...agent, effort: item.value }),
    })),
    { id: 'settings', label: 'Sign-in and plan', hint: 'In Settings, under Agents', icon: Settings, tone: 'go', separated: true, onSelect: onOpenSettings },
  ];

  return (
    <Menu
      label="Model"
      side="top"
      align="end"
      width={300}
      search={models.length > 8 ? 'Find a model' : undefined}
      note={locked ? 'The run that is working keeps its model. This is for your next message.' : undefined}
      items={items}
      trigger={(props) => (
        <button {...props} data-model-picker type="button" aria-label={`Model: ${currentName}. Change`} className="ui-row inline-flex h-8 min-w-0 items-center gap-1.5 rounded-lg px-2 text-[13px] text-ink-300 hover:bg-ink-800 aria-expanded:bg-ink-800">
          <Cpu size={16} strokeWidth={1.9} aria-hidden className="shrink-0 text-accent" />
          <span className="max-w-[11rem] truncate ui-fit-roomy">{currentName}{agent.effort ? ` · ${agent.effort}` : ''}</span>
          <ChevronDown size={14} aria-hidden className="shrink-0 text-ink-500" />
        </button>
      )}
    />
  );
}
