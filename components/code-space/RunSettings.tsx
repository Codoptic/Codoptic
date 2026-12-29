'use client';

import { Binoculars, Brain, ChevronDown, Code2, ListChecks, type LucideIcon } from 'lucide-react';
import { Menu, Tooltip, type Tone } from '@/components/ui';
import { EFFORT_LABELS, type EffortLevel } from '@/lib/agent/providers/effort';
import { CODE_SPACE_AGENT_MODES, normalizeCodeSpaceAgentMode, type CodeSpaceAgentMode } from '@/lib/code-space/agentModes';

type Choice = { label: string; hint: string; icon: LucideIcon; tone: Tone };

const MODES: Record<CodeSpaceAgentMode, Choice> = {
  ask: { label: 'Ask', hint: 'Answers from the project. Changes nothing.', icon: Binoculars, tone: 'good' },
  plan: { label: 'Plan', hint: 'Looks into it, asks you, then writes a plan to approve.', icon: ListChecks, tone: 'warn' },
  code: { label: 'Code', hint: 'Makes the changes and checks them.', icon: Code2, tone: 'go' },
};

function PickOne<T extends string>({ label, value, all, choices, disabled, onChange }: { label: string; value: T; all: readonly T[]; choices: Record<T, Choice>; disabled: boolean; onChange: (value: T) => void}) {
  const now = choices[value];
  const Icon = now.icon;
  return (
    <Menu
      label={label}
      side="top"
      align="start"
      width={280}
      items={all.map((id) => ({ ...choices[id], id, checked: id === value, onSelect: () => onChange(id) }))}
      trigger={(menu) => (
        <Tooltip text={now.hint}>
          <button {...menu} type="button" disabled={disabled} aria-label={`${label}: ${now.label}`} className="ui-target inline-flex h-9 items-center gap-1.5 rounded-md px-2 text-[13px] font-medium text-ink-100 hover:bg-ink-800 disabled:cursor-not-allowed disabled:opacity-40">
            <Icon size={18} strokeWidth={1.9} aria-hidden className={{ plain: '', go: 'text-accent', good: 'text-accent-cool', change: 'text-accent-warm', warn: 'text-warn', stop: 'text-danger' }[now.tone]} />
            {/* In a narrow box the icon stands for it, so Send stays inside. */}
            <span className="ui-fit-word">{now.label}</span>
            <ChevronDown size={14} aria-hidden className="text-ink-500" />
          </button>
        </Tooltip>
      )}
    />
  );
}

interface ChoiceProps<T> {
  value: T;
  disabled?: boolean;
  onChange: (value: T) => void;
}

export function ModePicker({ value, disabled = false, onChange }: ChoiceProps<CodeSpaceAgentMode>) {
  return <PickOne label="Mode" value={normalizeCodeSpaceAgentMode(value)} all={CODE_SPACE_AGENT_MODES} choices={MODES} disabled={disabled} onChange={onChange} />;
}

/** The picker's choices. Off is "Default" where nothing turns the model's thinking off: the model decides, and nothing is sent. */
function effortChoicesFor(offLabel: 'Off' | 'Default'): Record<EffortLevel, Choice> {
  return {
    off: offLabel === 'Off'
      ? { label: 'Off', hint: 'Off. The model is asked not to think before it answers.', icon: Brain, tone: 'plain' }
      : { label: 'Default', hint: 'Default. The model decides how much to think.', icon: Brain, tone: 'plain' },
    low: { label: EFFORT_LABELS.low, hint: 'Low. Quick replies; the model thinks a little.', icon: Brain, tone: 'good' },
    medium: { label: EFFORT_LABELS.medium, hint: 'Medium. The model thinks before each step.', icon: Brain, tone: 'go' },
    high: { label: EFFORT_LABELS.high, hint: 'High. The model thinks the most. Replies are slowest.', icon: Brain, tone: 'warn' },
  };
}

/** How hard the model thinks for a run. Only the levels this model takes are offered (effortChoices). */
export function EffortPicker({ value, choices, offLabel = 'Off', disabled = false, onChange }: ChoiceProps<EffortLevel> & { choices: readonly EffortLevel[]; offLabel?: 'Off' | 'Default' }) {
  return <PickOne label="Effort" value={value} all={choices} choices={effortChoicesFor(offLabel)} disabled={disabled} onChange={onChange} />;
}
