'use client';

import { Mic, Send, Square } from 'lucide-react';
import { forwardRef, useCallback, useEffect, type FormEvent, type KeyboardEvent } from 'react';
import { FileButton } from '@/components/phone/FileDraft';
import { PictureButton } from '@/components/code-space/pictures/PictureTray';
import { useVoiceInput, type Transcribe } from '@/components/code-space/voice/useVoiceInput';
import { VoiceBar } from '@/components/code-space/voice/VoiceBar';
import { IconButton } from '@/components/ui';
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
  /** Tells the screen the microphone is listening, so the face can show it. */
  onRecording?: (on: boolean) => void;
}

/**
 * The message box: files above it, a row for adding pictures and files, one outline that grows with the words, a voice
 * button, Stop while Tic is busy, and Send. Enter sends; Shift and Enter make a new line.
 */
export const Composer = forwardRef<HTMLTextAreaElement, ComposerProps>(function Composer({ name, draft, setDraft, busy, live, transcribe, attach, onSend, onStop, onRecording }, ref) {
  const voice = useVoiceInput(useCallback((words: string) => setDraft(addWords(draft, words)), [draft, setDraft]), transcribe);
  const recording = voice.state === 'listening';
  useEffect(() => onRecording?.(recording), [onRecording, recording]);
  const text = draft.trim();
  const hasFiles = attach.items.length > 0;
  const canSend = (text.length > 0 || hasFiles) && live && !attach.busy;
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
  const sendTip = !(text || hasFiles) ? 'Type a message or add a file first' : attach.busy ? 'Wait for the files to be read' : busy ? 'Queue it' : 'Send';
  return (
    <form onSubmit={submit} aria-label={`Message to ${name}`} className="shrink-0 border-t border-ink-700 bg-ink-950 px-3 pb-[max(10px,env(safe-area-inset-bottom))] pt-2">
      {voice.state === 'idle' && <AttachTray items={attach.items} error={attach.error} busy={attach.busy} onRemove={attach.remove} />}
      {voice.state !== 'idle' ? <VoiceBar voice={voice} touch /> : (
        <div className="flex items-end gap-1.5 rounded-[22px] border border-ink-600 bg-ink-950 p-1.5 pl-4 focus-within:outline focus-within:outline-2 focus-within:outline-accent">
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
      {voice.state === 'idle' && (
        <div className="mt-1.5 flex items-center gap-1">
          <PictureButton busy={attach.busy} disabled={!live} count={attach.items.length} touch onAdd={(files) => void attach.add(files)} />
          <FileButton busy={attach.busy} disabled={!live} count={attach.items.length} touch onAdd={(files) => void attach.add(files)} />
        </div>
      )}
    </form>
  );
});
