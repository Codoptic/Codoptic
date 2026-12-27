'use client';

import { ChevronDown, type LucideIcon } from 'lucide-react';
import { AgentMark } from '@/components/agents/AgentMark';
import { AgeNote, WindowMeter, tightestWindow } from '@/components/agents/AllowanceMeter';
import { Menu, Tooltip, type MenuItem } from '@/components/ui';
import type { AgentView } from '@/lib/agents/outside/overview';
import { AGENT_NAMES, OUTSIDE_AGENTS, type AgentId, type OutsideAgentId } from '@/lib/agents/outside/types';
import type { CodeSpaceAgentMode } from '@/lib/code-space/agentModes';
import type { AgentChoice } from './agentChoice';

/** A menu item's icon is the agent's own mark. The menu's size is the only thing the mark needs. */
function makeIcon(agent: AgentId): LucideIcon {
  const Icon = ({ size = 16 }: { size?: number }) => <AgentMark agent={agent} size={size} />;
  return Icon as unknown as LucideIcon;
}
const ICONS = Object.fromEntries((['codoptic', ...OUTSIDE_AGENTS] as AgentId[]).map((id) => [id, makeIcon(id)])) as Record<AgentId, LucideIcon>;

/** Installed and signed in, as far as the program can say. Signed in unknown (null) still counts. */
export function agentUsable(view: AgentView | undefined): boolean {
  return Boolean(view?.installed) && view?.signedIn !== false;
}

function reasonFor(view: AgentView | undefined, checking: boolean, failed: boolean): string {
  if (!view) return checking ? 'Checking…' : failed ? 'Could not check. Open Settings to look again.' : 'Checking…';
  if (!view.installed) return 'Not installed. Open Settings to see how.';
  if (view.signedIn === false) return 'Not signed in. Open Settings to sign in.';
  return view.allowance?.plan ? `${view.allowance.plan} plan` : 'Ready';
}

export interface AgentPickerProps {
  /** The conversation's agent; undefined is Codoptic's own. */
  agent: AgentChoice | undefined;
  mode: CodeSpaceAgentMode;
  views: AgentView[] | null;
  checking: boolean;
  failed: boolean;
  /** A run is working: its agent stays as it is, and this is for the next message. */
  locked: boolean;
  onChoose: (agent: AgentChoice | undefined) => void;
  onOpenSettings: () => void;
  /** The list was opened: the other agents are asked now, not before. */
  onOpen?: () => void;
}

/** Which agent does the work in this conversation. Other agents work in Code mode only. */
export function AgentPicker({ agent, mode, views, checking, failed, locked, onChoose, onOpenSettings, onOpen }: AgentPickerProps) {
  const currentId: AgentId = agent?.id ?? 'codoptic';
  const current = agent ? views?.find((item) => item.id === agent.id) : undefined;
  const now = Date.now();
  const window = current?.allowance ? tightestWindow(current.allowance) : undefined;

  const items: MenuItem[] = [
    { id: 'codoptic', label: 'Codoptic', hint: 'Its own models and checks', icon: ICONS.codoptic, checked: !agent, onSelect: () => onChoose(undefined) },
    ...OUTSIDE_AGENTS.map((id, index): MenuItem => {
      const view = views?.find((item) => item.id === id);
      const usable = agentUsable(view);
      // Until the programs have been asked, a choice is taken; the run reports anything the program then refuses.
      const open = usable || (!view && !failed);
      return {
        id,
        label: AGENT_NAMES[id],
        hint: reasonFor(view, checking, failed),
        icon: ICONS[id],
        checked: agent?.id === id,
        separated: index === 0,
        onSelect: () => (open ? onChoose({ id }) : onOpenSettings()),
      };
    }),
  ];

  const footer = current && current.allowance && window ? (
    <div className="space-y-1.5 px-1 pb-1">
      <p className="text-[13px] leading-5 text-ink-300">
        {AGENT_NAMES[current.id]}{current.allowance.plan ? ` · ${current.allowance.plan} plan` : ''}
      </p>
      <WindowMeter window={window} now={now} />
      <AgeNote readAt={current.allowance.readAt} now={now} />
    </div>
  ) : null;

  const tip = mode === 'code' ? 'Who does the work' : 'Other agents work in Code mode only. Ask and Plan go to Codoptic.';
  return (
    <Tooltip text={tip} side="top">
      <Menu
        label="Agent"
        side="top"
        align="start"
        width={300}
        note={locked ? 'The run that is working keeps its agent. This is for your next message.' : undefined}
        items={items}
        footer={footer}
        onOpen={onOpen}
        trigger={(props) => (
          <button {...props} data-agent-picker type="button" aria-label={`Agent: ${AGENT_NAMES[currentId]}. Change`} className="ui-row inline-flex h-8 min-w-0 items-center gap-1.5 rounded-lg px-2 text-[13px] text-ink-300 hover:bg-ink-800 aria-expanded:bg-ink-800">
            <AgentMark agent={currentId} size={16} />
            <span className="max-w-[8rem] truncate ui-fit-roomy">{AGENT_NAMES[currentId]}</span>
            <ChevronDown size={14} aria-hidden className="shrink-0 text-ink-500" />
          </button>
        )}
      />
    </Tooltip>
  );
}
