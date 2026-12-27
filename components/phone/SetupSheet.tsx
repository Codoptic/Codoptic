'use client';

import { Check, ListChecks, MessageCircleQuestion, SquareCode, type LucideIcon } from 'lucide-react';
import { Dialog, Switch } from '@/components/ui';
import { PHONE_MODELS } from '@/lib/remote/options';

export type Mode = 'code' | 'plan' | 'ask';
/** What the person chose last, so the next session starts the same way. */
export interface Setup { mode: Mode; model: string; thinking: boolean }

export const MODES: ReadonlyArray<{ id: Mode; label: string; icon: LucideIcon; hint: string }> = [
  { id: 'code', label: 'Code', icon: SquareCode, hint: 'Changes files and runs commands.' },
  { id: 'plan', label: 'Plan', icon: ListChecks, hint: 'Writes a plan for you to approve first.' },
  { id: 'ask', label: 'Ask', icon: MessageCircleQuestion, hint: 'Reads and answers. No files change.' },
];
export const ROW = 'flex min-h-[52px] w-full items-center gap-3 rounded-xl px-3 text-left active:bg-ink-800 disabled:opacity-50';
export const shortModel = (name: string) => name.split('/').pop() ?? name;

export function ModeList({ mode, onMode }: { mode: Mode; onMode: (mode: Mode) => void }) {
  return <ul className="-mx-2">{MODES.map((item) => <li key={item.id}><button type="button" aria-pressed={mode === item.id} onClick={() => onMode(item.id)} className={ROW}><item.icon size={20} aria-hidden className={`shrink-0 ${mode === item.id ? 'text-accent' : 'text-ink-400'}`} /><span className="min-w-0 flex-1"><span className="block text-base leading-6 text-ink-100">{item.label}</span><span className="block text-[13px] leading-5 text-ink-400">{item.hint}</span></span>{mode === item.id && <Check size={20} aria-hidden className="shrink-0 text-accent" />}</button></li>)}</ul>;
}

/** `first` is what a blank model means here: the Mac's default, or what the session already uses. */
export function ModelList({ setup, first, hint, onChange, onChosen }: { setup: Pick<Setup, 'model' | 'thinking'>; first: string; hint: string; onChange: (next: Partial<Setup>) => void; onChosen: () => void }) {
  return (
    <div className="space-y-4">
      <Switch label="Think before each step" hint="Slower. For models that can." checked={setup.thinking} onChange={(thinking) => onChange({ thinking })} />
      <ul className="-mx-2 border-t border-ink-700 pt-2">{['', ...PHONE_MODELS].map((item) => <li key={item}><button type="button" aria-pressed={setup.model === item} onClick={() => { onChange({ model: item }); onChosen(); }} className={ROW}><span className="min-w-0 flex-1 truncate text-base text-ink-100">{item ? shortModel(item) : first}{!item && <span className="ml-2 text-sm text-ink-400">{hint}</span>}</span>{setup.model === item && <Check size={20} aria-hidden className="shrink-0 text-accent" />}</button></li>)}</ul>
    </div>
  );
}

/** Mode, model and thinking for what is sent next in an open session. */
export function SessionSetup({ setup, model, onChange, onClose }: { setup: Setup; model?: string; onChange: (next: Partial<Setup>) => void; onClose: () => void }) {
  return (
    <Dialog title="How it works from here" onClose={onClose}>
      <div className="space-y-4">
        <ModeList mode={setup.mode} onMode={(mode) => onChange({ mode })} />
        <div className="border-t border-ink-700 pt-4"><ModelList setup={setup} first={model ? shortModel(model) : 'Same model'} hint="as now" onChange={onChange} onChosen={() => undefined} /></div>
      </div>
    </Dialog>
  );
}
