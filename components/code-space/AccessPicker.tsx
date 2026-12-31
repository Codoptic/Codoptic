'use client';

import { ChevronDown, KeyRound, ShieldCheck, Zap } from 'lucide-react';
import { useState } from 'react';
import { Button, Dialog, Menu, type MenuItem } from '@/components/ui';
import { useAccess } from '@/lib/code-space/client/access';
import type { CodeSpaceExecutionPolicy } from '@/lib/code-space/executionPolicy';

const LEVELS = {
  manual: { label: 'Review each change', hint: 'Every edit waits until you keep or undo it.', icon: ShieldCheck, tone: 'good', colour: 'text-accent-cool' },
  auto: { label: 'Ask for risky steps', hint: 'Edits are kept. Risky commands ask first.', icon: Zap, tone: 'warn', colour: 'text-warn' },
  full: { label: 'Full access', hint: 'Nothing asks for permission, in any run on this Mac.', icon: KeyRound, tone: 'stop', colour: 'text-danger' },
} as const;
type Level = keyof typeof LEVELS;

/** One word where there is no room for more: how much it may do is never left to a colour. */
const SHORT: Record<Level, string> = { manual: 'Review', auto: 'Safe', full: 'Full' };

/** Under the message box, always in words: how much the agent may do without asking. */
export function AccessPicker({ policy, locked, onPolicy }: { policy: CodeSpaceExecutionPolicy; locked: boolean; onPolicy: (policy: CodeSpaceExecutionPolicy) => void }) {
  const { access, change } = useAccess();
  const [agreeing, setAgreeing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(false);
  const level: Level = access?.full ? 'full' : policy;
  const { icon: Icon, label, colour } = LEVELS[level];

  const setFull = async (full: boolean) => {
    setBusy(true);
    const ok = await change(full);
    setProblem(!ok);
    setBusy(false);
    if (ok) setAgreeing(false);
    return ok;
  };
  const pick = async (next: Level) => {
    // Agreed to once: after that it is a plain choice.
    if (next === 'full') return void (access?.changedAt ? setFull(true) : setAgreeing(true));
    if (access?.full && !(await setFull(false))) return;
    onPolicy(next);
  };

  return (
    <div className="shrink-0">
      <Menu
        label="Permissions"
        side="top"
        align="end"
        width={300}
        note={locked && level !== 'full' ? 'A run is working. Full access applies to it at once; the other two from your next message.' : undefined}
        items={(['manual', 'auto', ...(access?.possible ? (['full'] as const) : [])] as Level[]).map((id): MenuItem => ({ id, label: LEVELS[id].label, hint: LEVELS[id].hint, icon: LEVELS[id].icon, tone: LEVELS[id].tone, checked: id === level, onSelect: () => void pick(id) }))}
        trigger={(props) => (
          <button {...props} type="button" disabled={busy} aria-label={`Permissions: ${label}`} className={`ui-row inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-[13px] font-medium hover:bg-ink-800 aria-expanded:bg-ink-800 disabled:opacity-50 ${colour}`}>
            <Icon size={16} strokeWidth={1.9} aria-hidden className="shrink-0" />
            {/* By the bar's own width: a narrow panel in a wide window left the project's name one letter. */}
            <span className="[@container_(max-width:480px)]:hidden">{label}</span>
            <span className="hidden [@container_(max-width:480px)]:inline">{SHORT[level]}</span>
            <ChevronDown size={14} aria-hidden className="shrink-0 text-ink-500" />
          </button>
        )}
      />
      {problem && !agreeing && <p role="alert" className="px-2 pt-1 text-[13px] text-danger">That did not change. Try again.</p>}
      {agreeing && (
        <Dialog
          title="Turn on Full access?"
          description="You are asked this once. It covers every run on this Mac, also the ones you start from your phone."
          onClose={() => setAgreeing(false)}
          actions={<><Button onClick={() => setAgreeing(false)}>Cancel</Button><Button icon={KeyRound} tone="stop" filled busy={busy} onClick={() => void setFull(true)}>Turn on</Button></>}
        >
          <ul className="list-disc space-y-1.5 pl-5 text-[15px] leading-[22px] text-ink-200">
            <li>Nothing asks for permission: commands, deletions, reading keys, clicking, sending or buying in your browser, and your Mac apps.</li>
            <li>A web page or file could trick an agent into doing something you did not want.</li>
            <li>A few commands stay blocked, such as wiping your home folder. Agents still ask you about the work itself.</li>
          </ul>
          {problem && <p role="alert" className="mt-3 text-[15px] text-danger">That did not work. Try again.</p>}
        </Dialog>
      )}
    </div>
  );
}
