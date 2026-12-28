'use client';

import { Mic, Send, Square } from 'lucide-react';
import { forwardRef, useCallback, type FormEvent, type KeyboardEvent } from 'react';
import { useVoiceInput, type Transcribe } from '@/components/code-space/voice/useVoiceInput';
import { VoiceBar } from '@/components/code-space/voice/VoiceBar';
import { IconButton } from '@/components/ui';
import { addWords } from './labels';

export interface ComposerProps {
  name: string;
  draft: string;
  setDraft: (text: string) => void;
  busy: boolean;
  live: boolean;
  transcribe?: Transcribe;
  onSend: (text: string) => void;
  onStop: () => void;
}

/** The message box: one outline, a voice button, Send, and Stop while Tic is busy. Enter sends; Shift and Enter make a new line. */
export const Composer = forwardRef<HTMLTextAreaElement, ComposerProps>(function Composer({ name, draft, setDraft, busy, live, transcribe, onSend, onStop }, ref) {
  const voice = useVoiceInput(useCallback((words: string) => setDraft(addWords(draft, words)), [draft, setDraft]), transcribe);
  const text = draft.trim();
  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (!text || !live) return;
    onSend(text);
  };
  const key = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submit();
    }
  };
  return (
    <form onSubmit={submit} aria-label={`Message to ${name}`} className="shrink-0 border-t border-ink-700 bg-ink-950 px-3 pb-[max(10px,env(safe-area-inset-bottom))] pt-2">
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
              placeholder={live ? `Tell ${name} what you need` : 'Waiting for your Mac'}
              disabled={!live}
              className="block max-h-40 w-full resize-none bg-transparent py-2.5 text-base leading-6 text-ink-100 placeholder:text-ink-400 focus:outline-none focus-visible:ring-0 sm:text-[15px]"
            />
          </label>
          <IconButton icon={Mic} label="Speak to Tic" tip="Speak" tone="go" className="!h-11 !w-11" disabled={!live || busy} onClick={voice.start} />
          {busy && <IconButton icon={Square} label={`Stop ${name}`} tip="Stop" tone="stop" filled className="!h-11 !w-11" onClick={onStop} />}
          <IconButton icon={Send} label="Send" tip={text ? 'Send' : 'Type a message first'} tone="go" filled className="!h-11 !w-11" type="submit" disabled={!text || !live} />
        </div>
      )}
    </form>
  );
});
