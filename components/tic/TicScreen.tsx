'use client';

import { Play, X } from 'lucide-react';
import { useCallback, useRef, useState } from 'react';
import type { Transcribe } from '@/components/code-space/voice/useVoiceInput';
import { Button, ErrorLine, IconButton } from '@/components/ui';
import type { TicAction } from '@/lib/tic/api';
import type { Approval } from '@/lib/tic/types';
import { Composer } from './Composer';
import { Conversation } from './Conversation';
import { Header, type PanelTab } from './Header';
import { NewTicDialog } from './NewTicDialog';
import { TicPanel } from './TicPanel';
import { useTic } from './useTic';

export interface TicScreenProps {
  /** The route that serves Tic: /api/tic on the Mac, /api/phone/tic on the phone. The Tic id goes in as ?tic=. */
  endpoint: string;
  /** False while the Mac cannot be reached: the box is kept, and nothing is sent. */
  live?: boolean;
  /** Turns a recording into words: the phone's own route, or the Mac's when left out. */
  transcribe?: Transcribe;
  /** The phone's session has ended: the page asks to be unlocked. */
  onUnauthorised?: () => void;
  /** The phone's passkey check for a given request; answers null when passed, else why not. */
  confirm?: (request: string) => Promise<string | null>;
  className?: string;
}

/** Tic's own screen: the conversation, the box, approvals, and the places behind them. Shared by the Mac page and the phone. */
export function TicScreen({ endpoint, live = true, transcribe, onUnauthorised, confirm, className = '' }: TicScreenProps) {
  const [picked, setPicked] = useState<string | null>(null);
  const { view, error, refresh, act } = useTic(endpoint, picked, onUnauthorised, confirm);
  const [draft, setDraft] = useState('');
  const [answering, setAnswering] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [panel, setPanel] = useState<PanelTab | null>(null);
  const [making, setMaking] = useState(false);
  const [pausing, setPausing] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);

  const run = useCallback(async (action: TicAction) => {
    setNotice(null);
    const reply = await act(action);
    if (!reply.ok) setNotice(reply.error);
    return reply;
  }, [act]);

  if (!view) {
    return (
      <div className={`flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center ${className}`}>
        {error ? <ErrorLine message={error} onRetry={() => void refresh()} /> : <p className="text-[15px] text-ink-300">Getting Tic ready.</p>}
      </div>
    );
  }

  const tic = view.tic;
  const paused = view.settings.paused === true;
  const togglePause = async () => {
    setPausing(true);
    await run({ do: 'settings', tic: tic.id, change: { paused: !paused } });
    setPausing(false);
  };
  const sendText = async (text: string) => {
    setDraft('');
    const reply = await run({ do: 'say', tic: tic.id, text });
    // Keep the words when they were not taken, so nothing typed is lost.
    if (!reply.ok) setDraft(text);
  };
  const answer = async (approval: Approval, yes: boolean, remember: boolean) => {
    setAnswering(approval.id);
    await run({ do: 'answer', tic: tic.id, approval: approval.id, yes, remember: remember || undefined });
    setAnswering(null);
  };

  return (
    <section aria-label={tic.name} className={`flex min-h-0 flex-1 flex-col bg-ink-950 ${className}`}>
      <Header
        tic={tic}
        tics={view.tics}
        onPick={setPicked}
        onNew={() => setMaking(true)}
        onPanel={setPanel}
        busy={view.busy}
        onFresh={() => void run({ do: 'fresh', tic: tic.id })}
        paused={paused}
        onPause={() => void togglePause()}
        live={live && !pausing}
      />
      {paused && (
        <div role="status" className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-warn/50 bg-warn/10 px-4 py-2.5">
          <p className="min-w-0 flex-1 text-[15px] leading-6 text-ink-100"><span className="font-semibold">Tic is paused.</span> It does nothing by itself and answers nothing until you resume.</p>
          <Button tone="go" filled icon={Play} className="min-h-11 shrink-0" busy={pausing} disabled={!live} onClick={() => void togglePause()}>Resume</Button>
        </div>
      )}
      {!live && <p role="status" className="shrink-0 border-b border-warn/50 bg-warn/10 px-4 py-2 text-[13px] leading-5 text-ink-100">Your Mac is not reachable. Messages wait until it is.</p>}
      {notice && (
        <div role="alert" className="flex shrink-0 items-start gap-2 border-b border-danger/50 bg-danger/10 px-4 py-2 text-[13px] leading-5 text-ink-100">
          <span className="min-w-0 flex-1 py-1">{notice}</span>
          <IconButton icon={X} label="Dismiss" tip="Dismiss" className="!h-11 !w-11 shrink-0" onClick={() => setNotice(null)} />
        </div>
      )}
      {error && <p role="status" className="shrink-0 px-4 pt-2 text-[13px] text-warn">{error}</p>}
      <Conversation
        name={tic.name}
        entries={view.entries}
        approvals={view.approvals}
        busy={view.busy}
        answering={answering}
        onAnswer={(approval, yes, remember) => void answer(approval, yes, remember)}
        onSuggest={(text) => { setDraft(text); box.current?.focus(); }}
      />
      {view.private && <p className="shrink-0 px-4 pt-1 text-[13px] leading-5 text-ink-400">Private conversation: read only by the model on this Mac.</p>}
      <Composer
        ref={box}
        name={tic.name}
        draft={draft}
        setDraft={setDraft}
        busy={view.busy}
        live={live}
        transcribe={transcribe}
        onSend={(text) => void sendText(text)}
        onStop={() => void run({ do: 'stop', tic: tic.id })}
      />
      {panel && (
        <TicPanel tab={panel} onTab={(next) => setPanel(next)} onClose={() => setPanel(null)} view={view} live={live} act={run} onNewTic={() => setMaking(true)} mac={endpoint === '/api/tic'} />
      )}
      {making && <NewTicDialog act={run} onClose={() => setMaking(false)} onMade={(id) => { setMaking(false); setPicked(id); }} />}
    </section>
  );
}
