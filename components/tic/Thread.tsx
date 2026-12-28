'use client';

import { Check, Lock, Pencil, RotateCw, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { Button, IconButton } from '@/components/ui';
import { CopyButton } from '@/components/phone/MessageActions';
import { ReadAloud, Words } from '@/components/phone/parts';
import { choiceOpen, lastIndexWhere } from './liveState';
import { clockOf, dayOf, VIA_WORDS } from './labels';
import type { ChoiceEntry, Choices } from './liveTypes';

export interface ThreadActions {
  readOnly?: boolean;
  /** Set while Tic is busy: Try again waits. */
  busy?: boolean;
  now: number;
  name: string;
  onEdit?: (text: string) => void;
  onRetry?: (text: string) => void;
  onChoose?: (text: string) => void;
  onOwnAnswer?: () => void;
}

/** The thread as list items, with a day break wherever the day changes. Wrap them in an ordered list. */
export function ThreadItems({ entries, ...actions }: ThreadActions & { entries: ChoiceEntry[] }) {
  const newestTic = lastIndexWhere(entries, 'tic');
  const lastYou = entries.filter((entry) => entry.role === 'you').at(-1)?.text ?? null;
  const shown = entries.filter((entry) => entry.role !== 'tool');
  return (
    <>
      {shown.map((entry, index) => {
        const previous = shown[index - 1];
        const newDay = !previous || dayOf(previous.at, actions.now) !== dayOf(entry.at, actions.now);
        const at = entries.indexOf(entry);
        const choices = !actions.readOnly && entry.role === 'tic' && entry.choices && choiceOpen(entries, at) ? entry.choices : null;
        return (
          <li key={entry.id} className="space-y-3">
            {newDay && <p className="pt-1 text-center text-[13px] font-medium leading-5 text-ink-400">{dayOf(entry.at, actions.now)}</p>}
            <Bubble
              entry={entry}
              {...actions}
              tryAgain={!actions.readOnly && !actions.busy && entry.role === 'tic' && at === newestTic ? lastYou : null}
              choices={choices}
            />
          </li>
        );
      })}
    </>
  );
}

function Bubble({ entry, tryAgain, choices, ...actions }: ThreadActions & { entry: ChoiceEntry; tryAgain: string | null; choices: Choices | null }) {
  if (entry.role === 'note') {
    return (
      <p className={`mx-auto max-w-xs text-center text-[13px] leading-5 ${entry.failed ? 'text-danger' : 'text-ink-400'}`}>
        {entry.failed && <TriangleAlert size={14} aria-hidden className="mr-1 inline align-[-2px]" />}
        {entry.text}
      </p>
    );
  }
  const yours = entry.role === 'you';
  const who = yours ? 'You said' : `${actions.name} said`;
  const meta = [clockOf(entry.at), entry.via && VIA_WORDS[entry.via], entry.private ? 'Read only on this Mac' : null, entry.untrusted ? 'Words from someone else' : null].filter(Boolean).join(' · ');
  return (
    <div className={`flex flex-col ${yours ? 'items-end' : 'items-start'}`}>
      {/* Your words as typed; Tic's with their formatting. No picture is ever loaded: its address could carry data out. */}
      <div className={`max-w-[86%] break-words rounded-2xl px-4 py-2.5 text-[16px] leading-6 text-ink-100 ${yours ? 'whitespace-pre-wrap rounded-br-md bg-accent/15' : 'rounded-bl-md border border-ink-700 bg-ink-900'} ${entry.failed ? 'text-danger' : ''}`}>
        <span className="sr-only">{who}: </span>
        {yours ? entry.text : <Words text={entry.text} showAddress />}
      </div>
      <div className={`flex max-w-full flex-wrap items-center gap-x-1 ${yours ? 'justify-end' : ''}`}>
        <p className="flex min-w-0 items-center gap-1 px-1 text-[13px] leading-5 text-ink-400">
          {entry.private && <Lock size={12} aria-hidden />}
          <span>{meta}</span>
        </p>
      {!actions.readOnly && (
        <div className="flex flex-wrap items-center">
          <CopyButton text={entry.text} label={yours ? 'Copy message' : 'Copy reply'} />
          {yours && actions.onEdit && <IconButton icon={Pencil} label="Edit this message" tip="Edit" tone="change" className="!h-11 !w-11" onClick={() => actions.onEdit?.(entry.text)} />}
          {!yours && <ReadAloud text={entry.text} />}
          {!yours && tryAgain && actions.onRetry && (
            <IconButton icon={RotateCw} label="Try again" tip="Try again" tone="warn" className="!h-11 !w-11" onClick={() => actions.onRetry?.(tryAgain)} />
          )}
        </div>
      )}
      </div>
      {choices && <Choose choices={choices} onChoose={actions.onChoose} onOwnAnswer={actions.onOwnAnswer} />}
    </div>
  );
}

/** Tic's options as big buttons. Several can be ticked, then sent together. "Or type your own" goes to the box. */
function Choose({ choices, onChoose, onOwnAnswer }: { choices: Choices; onChoose?: (text: string) => void; onOwnAnswer?: () => void }) {
  const [ticked, setTicked] = useState<string[]>([]);
  const toggle = (option: string) => setTicked((now) => (now.includes(option) ? now.filter((item) => item !== option) : [...now, option]));
  return (
    <div role="group" aria-label={choices.multi ? 'Choose any that fit' : 'Choose one'} className="mt-2 flex w-full max-w-[86%] flex-col gap-2">
      {choices.options.map((option) => (
        choices.multi ? (
          <button key={option} type="button" aria-pressed={ticked.includes(option)} onClick={() => toggle(option)} className={`ui-target flex min-h-11 w-full items-center gap-3 rounded-2xl border px-4 text-left text-[16px] leading-6 text-ink-100 ${ticked.includes(option) ? 'border-accent bg-accent/15' : 'border-ink-600 bg-ink-900'}`}>
            <span aria-hidden className={`flex h-5 w-5 shrink-0 items-center justify-center rounded border ${ticked.includes(option) ? 'border-accent bg-accent text-on-accent' : 'border-ink-500'}`}>{ticked.includes(option) && <Check size={14} />}</span>
            <span className="min-w-0 break-words">{option}</span>
          </button>
        ) : (
          <button key={option} type="button" onClick={() => onChoose?.(option)} className="ui-target min-h-11 w-full rounded-2xl border border-accent/60 bg-ink-900 px-4 text-left text-[16px] leading-6 text-ink-100 active:bg-accent/15">
            {option}
          </button>
        )
      ))}
      {choices.multi && (
        <Button tone="go" filled className="min-h-11 justify-center" disabled={ticked.length === 0} onClick={() => onChoose?.(choices.options.filter((option) => ticked.includes(option)).join(', '))}>Send choices</Button>
      )}
      {onOwnAnswer && (
        <button type="button" onClick={onOwnAnswer} className="ui-target min-h-11 self-start rounded-lg px-1 text-left text-[15px] text-accent underline underline-offset-2">or type your own</button>
      )}
    </div>
  );
}
