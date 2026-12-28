'use client';

import { AudioLines, History as HistoryIcon, Play, RotateCw, SquarePen, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { sendToMac, type Transcribe } from '@/components/code-space/voice/useVoiceInput';
import { plainSpeech } from '@/components/phone/parts';
import { Button, ErrorLine, IconButton } from '@/components/ui';
import type { Approval } from '@/lib/tic/types';
import { Composer } from './Composer';
import { Conversation, type PendingMessage } from './Conversation';
import { Header, type PanelTab } from './Header';
import { History } from './History';
import { type FaceLook } from './Face';
import { choiceOpen, faceStateOf, JUST_REPLIED_MS, lastIndexWhere, STALL_MS, STATUS_WORDS } from './liveState';
import { COLOURS, EXAMPLES, greetingOf } from './labels';
import type { ChatAction } from './liveTypes';
import { NewTicDialog } from './NewTicDialog';
import { readDraft, writeDraft } from './drafts';
import { TicPanel } from './TicPanel';
import { useTic } from './useTic';
import { VoiceMode } from './VoiceMode';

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

interface Unsent {
  text: string;
  error: string;
  /** The words are back in the box. */
  restored: boolean;
}

/** Tic's own screen: the conversation, the box, approvals, history and the places behind them. Shared by the Mac page and the phone. */
export function TicScreen({ endpoint, live: reachable = true, transcribe, onUnauthorised, confirm, className = '' }: TicScreenProps) {
  const [picked, setPicked] = useState<string | null>(null);
  const { view, live, error, refresh, act, loadConversation } = useTic(endpoint, picked, onUnauthorised, confirm);
  const [draft, setDraftText] = useState('');
  const draftNow = useRef('');
  const keptFor = useRef<string | null>(null);
  const [answering, setAnswering] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [unsent, setUnsent] = useState<Unsent | null>(null);
  const [pending, setPending] = useState<PendingMessage[]>([]);
  const [panel, setPanel] = useState<PanelTab | null>(null);
  const [making, setMaking] = useState(false);
  const [pausing, setPausing] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [talking, setTalking] = useState(false);
  const [recording, setRecording] = useState(false);
  const [replied, setReplied] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const [slow, setSlow] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const replyWatch = useRef<string | null | undefined>(undefined);
  const flash = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const ticId = view?.tic.id ?? null;

  const setDraft = useCallback((text: string) => {
    draftNow.current = text;
    setDraftText(text);
    if (keptFor.current) writeDraft(keptFor.current, text);
  }, []);

  // Each Tic keeps its own unsent words.
  useEffect(() => {
    if (!ticId) return;
    keptFor.current = ticId;
    replyWatch.current = undefined;
    const kept = readDraft(ticId);
    draftNow.current = kept;
    setDraftText(kept);
  }, [ticId]);

  const run = useCallback(async (action: ChatAction) => {
    setNotice(null);
    const reply = await act(action);
    if (!reply.ok) setNotice(reply.error);
    return reply;
  }, [act]);

  const entries = view?.entries ?? [];
  const replyIndex = lastIndexWhere(entries, 'tic');
  const replyEntry = replyIndex >= 0 ? entries[replyIndex] : null;
  const replyId = view ? (replyEntry?.id ?? null) : undefined;
  const replyText = replyEntry?.text ?? '';
  const replyName = view?.tic.name ?? '';

  // A finished reply is announced once, and the face shows "done" for a moment. The first load announces nothing.
  useEffect(() => {
    if (replyId === undefined) return;
    if (replyWatch.current === undefined) {
      replyWatch.current = replyId;
      return;
    }
    if (replyId === replyWatch.current) return;
    replyWatch.current = replyId;
    if (replyId === null) return;
    setAnnouncement(`${replyName} replied: ${plainSpeech(replyText).slice(0, 240)}`);
    setReplied(true);
    clearTimeout(flash.current);
    flash.current = setTimeout(() => setReplied(false), JUST_REPLIED_MS);
  }, [replyId, replyName, replyText]);

  useEffect(() => () => clearTimeout(flash.current), []);

  // Busy with no progress for a while: say so and offer Stop.
  const busy = Boolean(view?.busy);
  const growth = `${live?.turn ?? ''}:${live?.text.length ?? 0}:${live?.steps.length ?? 0}`;
  useEffect(() => {
    setSlow(false);
    if (!busy) return;
    const timer = setTimeout(() => setSlow(true), STALL_MS);
    return () => clearTimeout(timer);
  }, [busy, growth]);

  if (!view) {
    return (
      <div className={`flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center ${className}`}>
        {error ? <ErrorLine message={error} onRetry={() => void refresh()} /> : <p className="text-[15px] text-ink-300">Getting Tic ready.</p>}
      </div>
    );
  }

  const tic = view.tic;
  const paused = view.settings.paused === true;
  const queued = view.queued ?? [];
  const asking = view.approvals.length > 0 || entries.some((_, index) => choiceOpen(entries, index));
  const faceState = faceStateOf({ paused, asking, live, busy, recording, replied });
  const look: FaceLook = view.settings.look ?? 'orbit';
  const colour = COLOURS[tic.colour].hex;

  const togglePause = async () => {
    setPausing(true);
    await run({ do: 'settings', tic: tic.id, change: { paused: !paused } });
    setPausing(false);
  };

  // Sends the words at once, shown as Sending until Tic takes them. A refusal puts the words back and offers Try again.
  const send = async (text: string, fromBox: boolean) => {
    const id = `pending-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    setUnsent(null);
    setNotice(null);
    setPending((now) => [...now, { id, text }]);
    if (fromBox) setDraft('');
    const reply = await act({ do: 'say', tic: tic.id, text });
    setPending((now) => now.filter((item) => item.id !== id));
    if (!reply.ok) {
      const restored = fromBox && draftNow.current.trim() === '';
      if (restored) setDraft(text);
      setUnsent({ text, error: reply.error, restored });
    }
  };

  const answer = async (approval: Approval, yes: boolean, remember: boolean) => {
    setAnswering(approval.id);
    await run({ do: 'answer', tic: tic.id, approval: approval.id, yes, remember: remember || undefined });
    setAnswering(null);
  };

  const editWords = (text: string) => {
    setDraft(text);
    box.current?.focus();
  };

  return (
    <section aria-label={tic.name} className={`flex min-h-0 flex-1 flex-col bg-ink-950 ${className}`}>
      <Header
        tic={tic}
        tics={view.tics}
        onPick={setPicked}
        onNew={() => setMaking(true)}
        onPanel={setPanel}
        paused={paused}
        onPause={() => void togglePause()}
        live={reachable && !pausing}
        face={faceState}
        look={look}
        status={STATUS_WORDS[faceState]}
      />
      {paused && (
        <div role="status" className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-warn/50 bg-warn/10 px-4 py-2.5">
          <p className="min-w-0 flex-1 text-[15px] leading-6 text-ink-100"><span className="font-semibold">Tic is paused.</span> It does nothing by itself and answers nothing until you resume.</p>
          <Button tone="go" filled icon={Play} className="min-h-11 shrink-0" busy={pausing} disabled={!reachable} onClick={() => void togglePause()}>Resume</Button>
        </div>
      )}
      {!reachable && <p role="status" className="shrink-0 border-b border-warn/50 bg-warn/10 px-4 py-2 text-[13px] leading-5 text-ink-100">Your Mac is not reachable. Messages wait until it is.</p>}
      {unsent && (
        <div role="alert" className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-danger/50 bg-danger/10 px-4 py-2 text-[13px] leading-5 text-ink-100">
          <span className="min-w-0 flex-1">Not sent. {unsent.error}{unsent.restored ? ' Your words are back in the box.' : ''}</span>
          <Button icon={RotateCw} tone="go" className="min-h-11 shrink-0" disabled={!reachable} onClick={() => void send(unsent.text, unsent.restored)}>Try again</Button>
          <IconButton icon={X} label="Dismiss" tip="Dismiss" className="!h-11 !w-11 shrink-0" onClick={() => setUnsent(null)} />
        </div>
      )}
      {notice && (
        <div role="alert" className="flex shrink-0 items-start gap-2 border-b border-danger/50 bg-danger/10 px-4 py-2 text-[13px] leading-5 text-ink-100">
          <span className="min-w-0 flex-1 py-1">{notice}</span>
          <IconButton icon={X} label="Dismiss" tip="Dismiss" className="!h-11 !w-11 shrink-0" onClick={() => setNotice(null)} />
        </div>
      )}
      {error && <p role="status" className="shrink-0 px-4 pt-2 text-[13px] text-warn">{error}</p>}
      <div className="sr-only" role="status" aria-live="polite">{announcement}</div>

      {historyOpen ? (
        <History name={tic.name} conversations={view.conversations ?? []} load={loadConversation} onClose={() => setHistoryOpen(false)} />
      ) : (
        <>
          <div className="flex shrink-0 items-center justify-between gap-2 px-2 py-1">
            <Button icon={HistoryIcon} tone="plain" className="min-h-11" onClick={() => setHistoryOpen(true)}>History</Button>
            <Button icon={AudioLines} tone="go" className="min-h-11" disabled={!reachable || paused} onClick={() => setTalking(true)}>Talk</Button>
            <Button icon={SquarePen} tone="plain" className="min-h-11" disabled={view.busy} onClick={() => void run({ do: 'fresh', tic: tic.id })}>New chat</Button>
          </div>
          <Conversation
            name={tic.name}
            entries={entries}
            approvals={view.approvals}
            pending={pending}
            queued={queued}
            live={live}
            busy={view.busy}
            slow={slow}
            answering={answering}
            now={Date.now()}
            greeting={greetingOf(new Date().getHours())}
            face={{ state: faceState, colour, look }}
            examples={EXAMPLES}
            onAnswer={(approval, yes, remember) => void answer(approval, yes, remember)}
            onSuggest={(text) => editWords(text)}
            onChoose={(text) => void send(text, false)}
            onOwnAnswer={() => box.current?.focus()}
            onEdit={editWords}
            onRetry={(text) => void send(text, false)}
            onStop={() => void run({ do: 'stop', tic: tic.id })}
            onUnqueue={(id) => void run({ do: 'unqueue', tic: tic.id, id })}
          />
          {view.private && <p className="shrink-0 px-4 pt-1 text-[13px] leading-5 text-ink-400">Private conversation: read only by the model on this Mac.</p>}
          <Composer
            ref={box}
            name={tic.name}
            draft={draft}
            setDraft={setDraft}
            busy={view.busy}
            live={reachable}
            transcribe={transcribe}
            onSend={(text) => void send(text, true)}
            onStop={() => void run({ do: 'stop', tic: tic.id })}
            onRecording={setRecording}
          />
        </>
      )}
      {talking && (
        <VoiceMode
          transcribe={transcribe ?? sendToMac}
          say={async (text) => {
            const reply = await act({ do: 'say', tic: tic.id, text });
            return reply.ok ? { ok: true } : { ok: false, error: reply.error };
          }}
          liveText={live?.text ?? null}
          reply={replyEntry ? { id: replyEntry.id, text: replyEntry.text } : null}
          busy={view.busy}
          waiting={asking}
          colour={colour}
          look={look}
          onClose={() => setTalking(false)}
        />
      )}
      {panel && (
        <TicPanel tab={panel} onTab={(next) => setPanel(next)} onClose={() => setPanel(null)} view={view} live={reachable} act={run} onNewTic={() => setMaking(true)} mac={endpoint === '/api/tic'} />
      )}
      {making && <NewTicDialog act={run} onClose={() => setMaking(false)} onMade={(id) => { setMaking(false); setPicked(id); }} />}
    </section>
  );
}
