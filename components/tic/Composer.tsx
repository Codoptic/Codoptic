'use client';

import { BookOpen, CornerDownRight, Mic, Send, Square, X } from 'lucide-react';
import { forwardRef, useCallback, useEffect, type FormEvent, type KeyboardEvent } from 'react';
import { useVoiceInput, type Transcribe } from '@/components/code-space/voice/useVoiceInput';
import { VoiceBar } from '@/components/code-space/voice/VoiceBar';
import { IconButton } from '@/components/ui';
import { AddButton } from './AddButton';
import { AttachTray } from './AttachTray';
import type { AttachDraft } from './attachDraft';
import { addWords } from './labels';

export interface ComposerProps {
  name: string;
  draft: string;
  setDraft: (text: string) => void;
  /** Tic is replying. Send stays on: the message waits in the queue, and Stop shows. */
  busy: boolean;
  /** False while the Mac cannot be reached. */
  live: boolean;
  transcribe?: Transcribe;
  /** The files and pictures waiting to go with the message. */
  attach: AttachDraft;
  onSend: (text: string) => void;
  onStop: () => void;
  /** Stops the run and sends these words next, ahead of the queue. Offered only while Tic is busy and words are waiting. */
  onRedirect?: (text: string) => void;
  /** Tells the screen the microphone is listening, so the face can show it. */
  onRecording?: (on: boolean) => void;
  /** The saved how-tos. Typing "/" lists them; choosing one sends it with the next message. */
  skills: { id: string; name: string }[];
  skill: { id: string; name: string } | null;
  onSkill: (skill: { id: string; name: string } | null) => void;
}

/**
 * The message box: files above it, one outline that holds the add button and grows with the words, a voice
 * button, Stop while Tic is busy, and Send. Enter sends; Shift and Enter make a new line.
 */
export const Composer = forwardRef<HTMLTextAreaElement, ComposerProps>(function Composer({ name, draft, setDraft, busy, live, transcribe, attach, onSend, onStop, onRedirect, onRecording, skills, skill, onSkill }, ref) {
  const voice = useVoiceInput(useCallback((words: string) => setDraft(addWords(draft, words)), [draft, setDraft]), transcribe);
  const recording = voice.state === 'listening';
  useEffect(() => onRecording?.(recording), [onRecording, recording]);
  const text = draft.trim();
  const hasFiles = attach.items.length > 0;
  const canSend = (text.length > 0 || hasFiles || skill !== null) && live && !attach.busy;
  // Typing "/" opens the list of how-tos; the words after it only narrow the list.
  const listOpen = voice.state === 'idle' && skill === null && draft.startsWith('/');
  const filter = draft.slice(1).trim().toLowerCase();
  const matches = skills.filter((item) => item.name.toLowerCase().includes(filter));
  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (!canSend) return;
    onSend(text);
  };
  const key = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submit();
    }
  };
  const canRedirect = busy && canSend && onRedirect !== undefined;
  const redirect = () => {
    if (canRedirect) onRedirect?.(text);
  };
  const sendTip = !(text || hasFiles || skill) ? 'Type a message or add a file first' : attach.busy ? 'Wait for the files to be read' : busy ? 'Queue it' : 'Send';
  return (
    <form onSubmit={submit} aria-label={`Message to ${name}`} className="shrink-0 border-t border-ink-700 bg-ink-950 px-3 pb-[max(10px,env(safe-area-inset-bottom))] pt-2">
      {voice.state === 'idle' && <AttachTray items={attach.items} error={attach.error} busy={attach.busy} onRemove={attach.remove} />}
      {voice.state === 'idle' && skill && (
        <div className="mb-1.5 flex items-center gap-2 rounded-2xl border border-accent/60 bg-accent/10 pl-3">
          <BookOpen size={16} aria-hidden className="shrink-0 text-accent" />
          <p className="min-w-0 flex-1 truncate text-[15px] text-ink-100">Using {skill.name}</p>
          <IconButton icon={X} label={`Stop using ${skill.name}`} tip="Stop using" tone="plain" className="!h-11 !w-11 shrink-0" onClick={() => onSkill(null)} />
        </div>
      )}
      {listOpen && (
        <div className="mb-1.5 max-h-56 overflow-y-auto rounded-2xl border border-ink-600 bg-ink-900 p-1">
          {matches.length === 0 && (
            <p className="px-3 py-2 text-[13px] leading-5 text-ink-400">{skills.length ? 'No how-to matches.' : 'No saved how-tos yet. Tap Save as a skill on a reply that took a few steps.'}</p>
          )}
          <ul aria-label="Saved how-tos">
            {matches.map((item) => (
              <li key={item.id}>
                <button type="button" onClick={() => { onSkill(item); setDraft(''); }} className="ui-target flex min-h-11 w-full items-center gap-2 rounded-xl px-3 text-left text-[15px] text-ink-100 active:bg-accent/15 hover:bg-ink-800">
                  <BookOpen size={16} aria-hidden className="shrink-0 text-accent" />
                  <span className="min-w-0 truncate">{item.name}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {voice.state !== 'idle' ? <VoiceBar voice={voice} touch /> : (
        <div className="flex items-end gap-1.5 rounded-[22px] border border-ink-600 bg-ink-950 p-1.5 focus-within:outline focus-within:outline-2 focus-within:outline-accent">
          <AddButton busy={attach.busy} disabled={!live} count={attach.items.length} onAdd={(files) => void attach.add(files)} />
          <label className="min-w-0 flex-1 self-center">
            <span className="sr-only">Message to {name}</span>
            <textarea
              ref={ref}
              rows={1}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={key}
              enterKeyHint="send"
              placeholder={live ? (busy ? `Add to the queue for ${name}` : `Tell ${name} what you need`) : 'Waiting for your Mac'}
              disabled={!live}
              className="block max-h-40 min-h-11 w-full resize-none bg-transparent py-2.5 text-base leading-6 text-ink-100 placeholder:text-ink-400 [field-sizing:content] focus:outline-none focus-visible:ring-0 sm:text-[15px]"
            />
          </label>
          <IconButton icon={Mic} label="Speak to Tic" tip="Speak" tone="go" className="!h-11 !w-11" disabled={!live || busy} onClick={voice.start} />
          {busy && <IconButton icon={Square} label={`Stop ${name}`} tip="Stop" tone="stop" filled className="!h-11 !w-11" onClick={onStop} />}
          <IconButton icon={Send} label="Send" tip={sendTip} tone="go" filled className="!h-11 !w-11" type="submit" disabled={!canSend} />
        </div>
      )}
      {voice.state === 'idle' && canRedirect && (
        <div className="flex justify-end pt-1.5">
          <IconButton type="button" icon={CornerDownRight} tone="go" className="!h-11 !w-11" label="Change direction" tip="Stop this and send the next words first" onClick={redirect} />
        </div>
      )}
    </form>
  );
});
