'use client';

import { Binoculars, ChevronDown, Code2, Gauge, KeyRound, ListChecks, Rabbit, Rocket, ShieldCheck, Zap, type LucideIcon } from 'lucide-react';
import { IconButton, Menu, Tooltip, type Tone } from '@/components/ui';
import { CODE_SPACE_AGENT_MODES, normalizeCodeSpaceAgentMode, type CodeSpaceAgentMode } from '@/lib/code-space/agentModes';
import { CODE_SPACE_EXECUTION_POLICIES, normalizeCodeSpaceExecutionPolicy, type CodeSpaceExecutionPolicy } from '@/lib/code-space/executionPolicy';
import { RUNTIME_SCALE_PROFILES, normalizeRuntimeScaleProfile, type RuntimeScaleProfile } from '@/lib/code-space/scaleProfileMeta';

type Choice = { label: string; hint: string; icon: LucideIcon; tone: Tone };

const MODES: Record<CodeSpaceAgentMode, Choice> = {
  ask: { label: 'Ask', hint: 'Answers from the project. Changes nothing.', icon: Binoculars, tone: 'good' },
  plan: { label: 'Plan', hint: 'Looks into it, asks you, then writes a plan to approve.', icon: ListChecks, tone: 'warn' },
  code: { label: 'Code', hint: 'Makes the changes and checks them.', icon: Code2, tone: 'go' },
};

const POLICIES: Record<CodeSpaceExecutionPolicy, Choice> = {
  manual: { label: 'You decide on changes', hint: 'Each edit waits until you keep it or undo it.', icon: ShieldCheck, tone: 'good' },
  auto: { label: 'Keep safe changes', hint: 'Edits the server marks as safe are kept without asking.', icon: Zap, tone: 'warn' },
};

const SCALES: Record<RuntimeScaleProfile, Choice> = {
  standard: { label: 'Quick', hint: 'Short tasks. Few helpers and tight time limits.', icon: Rabbit, tone: 'good' },
  deep: { label: 'Deep', hint: 'Most tasks. Room for helpers and repairs.', icon: Gauge, tone: 'go' },
  massive: { label: 'Large', hint: 'Big changes across many files. More helpers, more time.', icon: Rocket, tone: 'change' },
  full_access_local: { label: 'Full access', hint: 'The largest limits. Together with “Keep safe changes”, nothing asks first, even outside the sandbox.', icon: KeyRound, tone: 'stop' },
};

function PickOne<T extends string>({ label, value, all, choices, disabled, onChange, wide }: { label: string; value: T; all: readonly T[]; choices: Record<T, Choice>; disabled: boolean; onChange: (value: T) => void; wide?: boolean }) {
  const now = choices[value];
  const Icon = now.icon;
  return (
    <Menu
      label={label}
      side="top"
      align="start"
      width={280}
      items={all.map((id) => ({ ...choices[id], id, checked: id === value, onSelect: () => onChange(id) }))}
      trigger={(menu) =>
        wide ? (
          <Tooltip text={now.hint}>
            <button {...menu} type="button" disabled={disabled} aria-label={`${label}: ${now.label}`} className="ui-target inline-flex h-9 items-center gap-1.5 rounded-md px-2 text-[13px] font-medium text-ink-100 hover:bg-ink-800 disabled:cursor-not-allowed disabled:opacity-40">
              <Icon size={18} strokeWidth={1.9} aria-hidden className={{ plain: '', go: 'text-accent', good: 'text-accent-cool', change: 'text-accent-warm', warn: 'text-warn', stop: 'text-danger' }[now.tone]} />
              {/* In a narrow box the icon stands for it, so Send stays inside. */}
              <span className="ui-fit-word">{now.label}</span>
              <ChevronDown size={14} aria-hidden className="text-ink-500" />
            </button>
          </Tooltip>
        ) : (
          <IconButton {...menu} icon={Icon} tone={now.tone} label={`${label}: ${now.label}`} disabled={disabled} />
        )
      }
    />
  );
}

interface ChoiceProps<T> {
  value: T;
  disabled?: boolean;
  onChange: (value: T) => void;
}

export function ModePicker({ value, disabled = false, onChange }: ChoiceProps<CodeSpaceAgentMode>) {
  return <PickOne wide label="Mode" value={normalizeCodeSpaceAgentMode(value)} all={CODE_SPACE_AGENT_MODES} choices={MODES} disabled={disabled} onChange={onChange} />;
}

export function PolicyPicker({ value, disabled = false, onChange }: ChoiceProps<CodeSpaceExecutionPolicy>) {
  return <PickOne label="Changes" value={normalizeCodeSpaceExecutionPolicy(value)} all={CODE_SPACE_EXECUTION_POLICIES} choices={POLICIES} disabled={disabled} onChange={onChange} />;
}

export function EffortPicker({ value, disabled = false, onChange }: ChoiceProps<RuntimeScaleProfile>) {
  return <PickOne label="Effort" value={normalizeRuntimeScaleProfile(value)} all={RUNTIME_SCALE_PROFILES} choices={SCALES} disabled={disabled} onChange={onChange} />;
}
