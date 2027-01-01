'use client';

import { BookmarkPlus, Check, FileText, Lock, Pencil, RotateCw, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { Button, IconButton } from '@/components/ui';
import { CopyButton } from '@/components/phone/MessageActions';
import { ReadAloud, Words } from '@/components/phone/parts';
import { choiceOpen, lastIndexWhere } from './liveState';
import { clockOf, dayOf, VIA_WORDS } from './labels';
import { splitAttachedText } from './attachFormat';
import { Rating } from './Rating';
import type { ChoiceEntry, Choices } from './liveTypes';
import { FileCards } from './FileCards';
import { TicCards } from './TicCards';
import { AppCard, type DraftUndo } from '@/components/chat/AppCard';
import type { JobView } from '@/lib/media/jobView';
import type { LearnedFact, TicFile } from '@/lib/tic/types';

export interface ThreadActions {
  /** The chat's id, for the app cards in it (their Stop is the chat's own). */
  conversation?: string;
  readOnly?: boolean;
  /** Set while Tic is busy: Try again waits. */
  busy?: boolean;
  now: number;
  name: string;
  onEdit?: (text: string) => void;
  onRetry?: (text: string) => void;
  onChoose?: (text: string) => void;
  onOwnAnswer?: () => void;
  /** Marks one of Tic's replies good or bad; null clears the mark. */
  onRate?: (entryId: string, rating: 'good' | 'bad' | null, reason?: string) => void;
  /** Drafts one of Tic's replies into a saved how-to. Nothing is kept until the person taps Keep. */
  onSaveSkill?: (entryId: string) => void;
  /** Opens "Show Tic how", the same Start step as the Skills panel. */
  onStartRecording?: () => void;
  /** The reply whose how-to is being drafted, if any. */
  savingSkill?: string | null;
  /** Keeps a fact Tic learned from the person's words (it becomes theirs), or forgets it. */
  onKeepFact?: (factId: string) => void;
  onForgetFact?: (factId: string) => void;
  /** Stages a file a tool made into the message being written, with the same checks as a picked file. */
  onUseFile?: (file: TicFile) => void;
  /** Change it and Use it on a picture's line: the words go back in and the picture is attached. */
  onPictureChange?: (job: JobView, file: File) => void;
  onPictureUse?: (job: JobView, file: File) => void;
  /** Text a card adds to the message box, on a new line. Never sent. */
  onCardText?: (text: string) => DraftUndo | void;
}

/** The thread as list items, with a day break wherever the day changes. Wrap them in an ordered list. */
export function ThreadItems({ entries, ...actions }: ThreadActions & { entries: ChoiceEntry[] }) {
  const newestTic = lastIndexWhere(entries, 'tic');
  // The last thing the person sent. Its file contents are not shown or sent again, so Try again is not offered for it.
  const sent = entries.filter((entry) => entry.role === 'you' || (entry.role === 'note' && splitAttachedText(entry.text).attached)).at(-1);
  const lastYou = sent && !splitAttachedText(sent.text).attached ? sent.text : null;
  // A tool's words stay out of the chat; the files it made, and any card it offers, are shown.
  const shown = entries.filter((entry) => entry.role !== 'tool' || (entry.files?.length ?? 0) > 0 || (entry.cards?.length ?? 0) > 0 || entry.appView);
  // Once a chat has read outside words, every later reply carries the mark. Saying so once, where it starts, is enough.
  const marked = shown.find((entry) => entry.role === 'tic' && entry.untrusted && entry.text)?.id;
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
            {entry.role === 'tool' ? <><FileCards files={entry.files ?? []} onUse={actions.onUseFile} onPictureChange={actions.onPictureChange} onPictureUse={actions.onPictureUse} />{entry.cards?.length ? <TicCards cards={entry.cards} /> : null}{entry.appView ? <AppCard server={entry.appView.server} tool={entry.appView.tool} uri={entry.appView.uri} text={entry.appView.text} keep={entry.appView.keep} conversation={actions.conversation} onDraft={actions.onCardText} /> : null}</> : <><Bubble
              entry={entry}
              outsideFrom={entry.id === marked}
              {...actions}
              tryAgain={!actions.readOnly && !actions.busy && entry.role === 'tic' && entry.via !== 'checkin' && entry.via !== 'routine' && entry.via !== 'goal' && at === newestTic ? lastYou : null}
              saveable={!actions.readOnly && !actions.busy && entry.role === 'tic' && entry.canSave === true}
              choices={choices}
              between={entry.via === 'goal' && entries.slice(at + 1).find((later) => later.role === 'you' || (later.role === 'tic' && later.text))?.role === 'tic'}
            />{entry.files?.length ? <FileCards files={entry.files} onUse={actions.onUseFile} onPictureChange={actions.onPictureChange} onPictureUse={actions.onPictureUse} /> : null}{entry.appView ? <AppCard server={entry.appView.server} tool={entry.appView.tool} uri={entry.appView.uri} text={entry.appView.text} keep={entry.appView.keep} conversation={actions.conversation} onDraft={actions.onCardText} /> : null}</>}
          </li>
        );
      })}
    </>
  );
}

/** `between`: a step on the way to a goal, with more after it. It is the end that is worth marking or keeping, so a step has Copy only. */
function Bubble({ entry, outsideFrom, tryAgain, saveable, choices, between, ...actions }: ThreadActions & { entry: ChoiceEntry; outsideFrom: boolean; tryAgain: string | null; saveable: boolean; choices: Choices | null; between: boolean }) {
  // A message with files is written as a note for the model, but the person sent it: it is shown as their own words.
  const parts = entry.role === 'tic' ? null : splitAttachedText(entry.text);
  const attached = parts?.attached === true;
  if (entry.role === 'note' && !attached) {
    return (
      <p className={`mx-auto max-w-xs text-center text-[13px] leading-5 ${entry.failed ? 'text-danger' : 'text-ink-400'}`}>
        {entry.failed && <TriangleAlert size={14} aria-hidden className="mr-1 inline align-[-2px]" />}
        {entry.text}
      </p>
    );
  }
  const yours = entry.role === 'you' || attached;
  // The typed words only: a file's contents stay out of the bubble, Edit and Copy.
  const words = parts && attached ? parts.words : entry.text;
  const files = parts && attached ? parts.files : [];
  const who = yours ? 'You said' : `${actions.name} said`;
  const meta = [
    clockOf(entry.at),
    entry.via && VIA_WORDS[entry.via],
    // Your own files are listed below the message.
    outsideFrom ? 'Outside words read from here on, so Tic asks before acting' : null,
  ].filter(Boolean).join(' · ');
  return (
    <div className={`flex flex-col ${yours ? 'items-end' : 'items-start'}`}>
      {/* Both sides with their formatting, your line breaks kept. No picture is ever loaded: its address could carry data out. */}
      {(words || !files.length) && (
        <div className={`max-w-[86%] break-words rounded-2xl px-4 py-2.5 text-[16px] leading-6 text-ink-100 ${yours ? 'rounded-br-md bg-accent/15 [&_p]:whitespace-pre-wrap' : 'rounded-bl-md border border-ink-700 bg-ink-900'} ${entry.failed ? 'text-danger' : ''}`}>
          <span className="sr-only">{who}: </span>
          <Words text={words} showAddress={!yours} asTyped={yours} />
        </div>
      )}
      {files.length > 0 && (
        <ul aria-label="Files you sent" className="mt-1.5 flex max-w-[86%] flex-wrap justify-end gap-1.5">
          {files.map((file, index) => (
            <li key={`${index}-${file.name}`} className="flex min-h-11 max-w-full items-center gap-2 rounded-xl border border-ink-600 bg-ink-900 px-3 text-[13px] text-ink-200">
              <FileText size={16} aria-hidden className="shrink-0 text-accent" />
              <span className="min-w-0 truncate">{file.name}</span>
              <span className="shrink-0 text-ink-400">{file.kb} KB</span>
              {file.unread && <span className="shrink-0 text-warn">Not read</span>}
            </li>
          ))}
        </ul>
      )}
      <div className={`flex max-w-full flex-wrap items-center gap-x-1 ${yours ? 'justify-end' : ''}`}>
        <p className="flex min-w-0 items-center gap-1 px-1 text-[13px] leading-5 text-ink-400">
          <span>{meta}</span>
          {/* The line under the conversation says the same in words. */}
          {entry.private && <><Lock size={12} aria-hidden className="shrink-0" /><span className="sr-only">Read only on this Mac</span></>}
        </p>
        {!actions.readOnly && (
          <div className="flex flex-wrap items-center">
            <CopyButton text={words} label={yours ? 'Copy message' : 'Copy reply'} />
            {yours && actions.onEdit && !attached && <IconButton icon={Pencil} label="Edit this message" tip="Edit" tone="change" className="!h-11 !w-11" onClick={() => actions.onEdit?.(words)} />}
            {!yours && !between && <ReadAloud text={words} />}
            {!yours && tryAgain && actions.onRetry && (
              <IconButton icon={RotateCw} label="Try again" tip="Try again" tone="warn" className="!h-11 !w-11" onClick={() => actions.onRetry?.(tryAgain)} />
            )}
            {!yours && entry.offer === 'record' && actions.onStartRecording && (
              <button type="button" onClick={() => actions.onStartRecording?.()} className="mt-2 min-h-11 rounded-xl border border-ink-600 px-3 text-[15px] text-ink-100">Show Tic how</button>
            )}
            {saveable && !between && actions.onSaveSkill && (
              <IconButton icon={BookmarkPlus} label="Save as a skill" tip="Save as a skill" tone="plain" className="!h-11 !w-11" busy={actions.savingSkill === entry.id} onClick={() => actions.onSaveSkill?.(entry.id)} />
            )}
          </div>
        )}
        {!yours && !between && !actions.readOnly && actions.onRate && (
          <Rating feedback={entry.feedback} brief={entry.digest === 'brief'} onRate={(rating, reason) => actions.onRate?.(entry.id, rating, reason)} />
        )}
      </div>
      {!yours && entry.learned?.length ? <Learned facts={entry.learned} readOnly={actions.readOnly === true} onKeep={actions.onKeepFact} onForget={actions.onForgetFact} /> : null}
      {choices && <Choose choices={choices} onChoose={actions.onChoose} onOwnAnswer={actions.onOwnAnswer} />}
    </div>
  );
}

/**
 * What Tic learned from the person's words, under the reply. Each fact is in use already; Keep makes it confirmed and Forget
 * removes it. Pressing nothing leaves it as it is.
 */
function Learned({ facts, readOnly, onKeep, onForget }: { facts: LearnedFact[]; readOnly: boolean; onKeep?: (factId: string) => void; onForget?: (factId: string) => void }) {
  return (
    <div aria-label="Learned from your words" className="mt-1.5 w-full max-w-[86%] rounded-xl border border-ink-700 bg-ink-900/60 px-3 py-2 text-[13px] leading-5 text-ink-300">
      <p className="font-medium text-ink-400">Learned</p>
      <ul className="mt-1 space-y-1">
        {facts.map((fact) => (
          <li key={fact.id} className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="min-w-0 flex-1 break-words text-ink-200">{fact.text}{fact.replaced ? <span className="block text-ink-400">Replaced: {fact.replaced}</span> : null}</span>
            {fact.decided ? (
              <span className="text-ink-400">{fact.decided === 'kept' ? 'Kept' : 'Forgotten'}</span>
            ) : !readOnly && onKeep && onForget ? (
              <span className="flex shrink-0 items-center">
                <Button className="min-h-11" aria-label={`Keep: ${fact.text}`} onClick={() => onKeep(fact.id)}>Keep</Button>
                <Button tone="stop" className="min-h-11" aria-label={`Forget: ${fact.text}`} onClick={() => onForget(fact.id)}>Forget</Button>
              </span>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Tic's options as big buttons. Several can be ticked, then sent together. "Or type your own" goes to the box. */
export function Choose({ choices, onChoose, onOwnAnswer }: { choices: Choices; onChoose?: (text: string) => void; onOwnAnswer?: () => void }) {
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
          <button key={option} type="button" onClick={() => onChoose?.(option)} className="ui-target inline-flex min-h-11 max-w-full items-center self-start rounded-full border border-accent bg-accent/10 px-5 text-left text-[16px] font-medium leading-6 text-ink-100 transition-colors hover:bg-accent/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-ink-950 active:bg-accent/25">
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
