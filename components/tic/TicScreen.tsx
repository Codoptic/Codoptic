'use client';

import { Play, RotateCw, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { sendToMac, type Transcribe } from '@/components/code-space/voice/useVoiceInput';
import { plainSpeech } from '@/components/phone/parts';
import { ErrorLine, IconButton } from '@/components/ui';
import type { Approval, TicFile } from '@/lib/tic/types';
import { ticFileUrl } from './FileCards';
import type { SkillDraftView } from '@/lib/tic/api';
import type { SkillWordsShape } from '@/lib/tic/skillFacts';
import { SkillForm } from './SkillForm';
import { Composer } from './Composer';
import { Conversation, type PendingMessage } from './Conversation';
import { RecordDialog } from './RecordDialog';
import { RecordingBanner } from './RecordingBanner';
import { UndoNotice } from '@/components/ui/UndoNotice';
import { useAttachDraft, type Stage } from './attachDraft';
import { cardLineOf, forgetCardLines, putBackCardLine, takeCardBlock } from '@/lib/mcpApps/cardContext';
import type { RichInputHandle } from '@/components/composer/RichInput';
import { DropCover, useFileDrop } from '@/components/composer/useFileDrop';
import { attachedLabel } from './attachFormat';
import type { Routine } from '@/lib/tic/types';
import { Header, type PanelTab } from './Header';
import { History } from './History';
import { type FaceLook } from './Face';
import { goingJobs, JobStrip, jobStatus } from './JobStrip';
import { choiceOpen, faceStateOf, JUST_REPLIED_MS, lastIndexWhere, STALL_MS, STATUS_WORDS } from './liveState';
import { COLOURS, greetingOf } from './labels';
import type { ChatAction } from './liveTypes';
import { NewChatDialog } from './NewChatDialog';
import { NewTicDialog } from './NewTicDialog';
import { readDraft, readSending, writeDraft, writeSending } from './drafts';
import { draftWithAsk, focusAtEnd, takeAsk } from '@/lib/plugins/draft';
import { heldByServer, orphaned, ORPHAN_MS, type SendingWords } from './sending';
import { TicPanel } from './TicPanel';
import { downloadTicExport } from './exportFile';
import { stopConversationLive } from '@/lib/mcpApps/liveCards';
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
  /** The Tic to open first, from Needs you. The page's own ?tic= still wins when it is there. */
  initialTic?: string;
  className?: string;
}

interface Unsent {
  text: string;
  error: string;
  /** The words are back in the box. */
  restored: boolean;
  /** The files went with the words, and are still in the tray. */
  files: boolean;
}

/** "Next check 3:00 pm", for the first check-in still to come; null when none is set. */
export function nextCheckWords(routines: readonly Routine[], now: number): string | null {
  const next = routines
    .filter((routine) => routine.kind === 'checkin' && routine.enabled && routine.nextAt !== null && routine.nextAt >= now)
    .sort((a, b) => a.nextAt! - b.nextAt!)[0];
  if (!next) return null;
  const when = new Date(next.nextAt!);
  const time = when.toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' }).replace(/\s/g, ' ');
  const sameDay = new Date(now).toDateString() === when.toDateString();
  return `Next check ${sameDay ? time : `${when.toLocaleDateString('en-AU', { weekday: 'short' })} ${time}`}`;
}

/** Tic's own screen: the conversation, the box, approvals, history and the places behind them. Shared by the Mac page and the phone. */
export function TicScreen({ endpoint, live: reachable = true, transcribe, onUnauthorised, confirm, className = '', initialTic }: TicScreenProps) {
  const [picked, setPicked] = useState<string | null>(initialTic && /^[a-z0-9_-]{1,64}$/i.test(initialTic) ? initialTic : null);
  // A link from another Tic's reply (/tic?tic=…) opens that Tic's chat.
  useEffect(() => {
    const wanted = new URLSearchParams(window.location.search).get('tic');
    if (wanted && /^[a-z0-9_-]{1,64}$/i.test(wanted)) setPicked(wanted);
  }, []);
  const { view, live, error, refresh, act, loadConversation, missing } = useTic(endpoint, picked, onUnauthorised, confirm);
  const [draft, setDraftText] = useState('');
  const draftNow = useRef('');
  const keptFor = useRef<string | null>(null);
  const [answering, setAnswering] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // A Tic that is no longer here (a saved or linked id): the page shows the first Tic, and says so once.
  useEffect(() => {
    if (!missing) return;
    setPicked(null);
    setNotice('That Tic is no longer here. Showing your first Tic.');
    const address = new URL(window.location.href);
    address.searchParams.delete('tic');
    window.history.replaceState(null, '', address.toString());
  }, [missing]);
  const [unsent, setUnsent] = useState<Unsent | null>(null);
  // Sent from this screen and not yet in the server's data. Kept on this device, and cleared only once the view holds the message.
  const [pending, setPending] = useState<SendingWords[]>([]);
  const pendingFor = useRef<string | null>(null);
  // Messages whose request is still open in this visit: they are never taken back to the box as not sent.
  const inFlight = useRef(new Set<string>());
  const setSending = useCallback((next: SendingWords[] | ((now: SendingWords[]) => SendingWords[])) => {
    setPending((now) => {
      const value = typeof next === 'function' ? next(now) : next;
      if (pendingFor.current) writeSending(pendingFor.current, value);
      return value;
    });
  }, []);
  const [panel, setPanel] = useState<PanelTab | null>(null);
  const exportNow = () => { if (view) void downloadTicExport(endpoint, view.tic.id).then((problem) => setNotice(problem ?? 'Export saved.')); };
  /** The saved how-to chosen for the next message. */
  const [skill, setSkill] = useState<{ id: string; name: string } | null>(null);
  // A how-to chosen for one Tic is not sent to another.
  useEffect(() => setSkill(null), [view?.tic.id]);
  /** The reply whose how-to is being drafted, and the draft waiting for Keep. */
  const [drafting, setDrafting] = useState<string | null>(null);
  const [draftOf, setDraftOf] = useState<SkillDraftView | null>(null);
  /** "Show Tic how": the dialog that watches a tab and checks the steps. */
  const [recordOpen, setRecordOpen] = useState(false);
  const [making, setMaking] = useState(false);
  const [starting, setStarting] = useState(false);
  const [pausing, setPausing] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [talking, setTalking] = useState(false);
  const [recording, setRecording] = useState(false);
  const [replied, setReplied] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const [slow, setSlow] = useState(false);
  const box = useRef<RichInputHandle>(null);
  const replyWatch = useRef<string | null | undefined>(undefined);
  const flash = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const ticId = view?.tic.id ?? null;

  // On the phone each file is kept on the Mac at once, so the message only names it. On the Mac, files go with the message.
  const stage = useCallback<Stage>(async (name, data) => {
    if (!ticId) throw new Error('Tic is not ready yet. Try again.');
    const response = await fetch(`${endpoint}/attachment?tic=${encodeURIComponent(ticId)}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, data }) });
    const body = (await response.json().catch(() => null)) as { ok?: boolean; error?: string; id?: string; name?: string; kind?: 'pdf' | 'text' | 'picture'; kb?: number } | null;
    if (!response.ok || !body?.ok || !body.id || !body.name || !body.kind || !body.kb) throw new Error(body?.error ?? 'The file could not be attached.');
    return { id: body.id, name: body.name, kind: body.kind, kb: body.kb };
  }, [endpoint, ticId]);
  const attach = useAttachDraft(endpoint === '/api/tic' ? null : stage);
  const drop = useFileDrop((files) => void attach.add(files));
  // A file a tool made goes into the message the same way a picked file does: its bytes are read, then checked by the draft.
  const stageTicFile = useCallback(async (file: TicFile) => {
    const response = await fetch(ticFileUrl(file));
    if (!response.ok) return;
    const blob = await response.blob();
    await attach.add([new File([blob], file.name, { type: file.mime })]);
  }, [attach]);

  const setDraft = useCallback((text: string) => {
    draftNow.current = text;
    setDraftText(text);
    if (keptFor.current) writeDraft(keptFor.current, text);
  }, []);

  // A card's text goes on a new line of the box. The card gets back how to take it out, as long as the box still holds it.
  const addCardText = useCallback((text: string) => {
    const before = draftNow.current;
    const after = [before, text].filter((part) => part !== '').join('\n');
    setDraft(after);
    return () => {
      if (draftNow.current !== after) return false;
      setDraft(before);
      return true;
    };
  }, [setDraft]);

  // Each Tic keeps its own unsent words, and the messages still being sent.
  useEffect(() => {
    if (!ticId) return;
    keptFor.current = ticId;
    replyWatch.current = undefined;
    const kept = readDraft(ticId);
    // Words staged by "Ask in Tic" go after the unsent draft, with the caret at the end. They are not saved until the person types.
    const asked = takeAsk('tic');
    const next = draftWithAsk(kept, asked);
    draftNow.current = next;
    setDraftText(next);
    if (asked !== null) requestAnimationFrame(() => focusAtEnd(document.querySelector<HTMLElement>('[data-testid="tic-editor"]')));
    pendingFor.current = ticId;
    setPending(readSending(ticId));
  }, [ticId]);

  // A message leaves "sending" only when the server's data holds it. One that never shows, and is not on its way, goes back to the box.
  useEffect(() => {
    if (!view) return;
    const now = Date.now();
    const held = (item: SendingWords) => heldByServer(item.id, view.entries, view.queued ?? []);
    const open = (item: SendingWords) => inFlight.current.has(item.id);
    const lost = pending.filter((item) => !held(item) && !open(item) && orphaned(item, now));
    // An accepted message that never shows is dropped quietly: the server took it.
    const gone = (item: SendingWords) => held(item) || lost.includes(item) || (item.accepted === true && !open(item) && now - item.at > ORPHAN_MS);
    if (pending.some(gone)) setSending(pending.filter((item) => !gone(item)));
    if (lost.length) {
      const words = lost.map((item) => item.typed ?? item.text).filter(Boolean).join('\n');
      const restored = words !== '' && draftNow.current.trim() === '';
      if (restored) setDraft(words);
      setUnsent({ text: words, error: 'It did not reach Tic before the page was reloaded.', restored, files: false });
    }
    // Runs on each read of Tic, and when the saved list is first read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, pending]);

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
  const going = goingJobs(view.jobs ?? []);
  const faceState = faceStateOf({ paused, asking, live, busy, recording, replied, jobs: going.length > 0 });
  const look: FaceLook = view.settings.look ?? 'orbit';
  const colour = COLOURS[tic.colour].hex;

  const togglePause = async () => {
    setPausing(true);
    await run({ do: 'settings', tic: tic.id, change: { paused: !paused } });
    setPausing(false);
  };

  // Sends the words at once, shown as Sending until Tic takes them. A refusal puts the words back and offers Try again.
  // Files go only with a message from the box; they stay in the tray until the message has been taken.
  // "redirect" stops the run going on and sends these words next: the same as a message, with the same retry.
  const send = async (text: string, fromBox: boolean, withFiles = fromBox, mode: 'say' | 'redirect' = 'say') => {
    const refs = withFiles ? attach.refs() : [];
    // A how-to is chosen only from the box; it goes with this message and is cleared once the message is taken.
    const chosen = fromBox ? skill : null;
    if (!text && !refs.length && !chosen) return;
    // A line an app card left goes with a message from the box, framed as the card's text; it is kept out of the person's bubble.
    const waitingCard = fromBox ? cardLineOf(tic.id) : null;
    const cardBlock = fromBox ? takeCardBlock(tic.id) : null;
    const id = `pending-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    setUnsent(null);
    setNotice(null);
    inFlight.current.add(id);
    setSending((now) => [...now, { id, text: text || (chosen ? `Using ${chosen.name}` : 'Sending files'), typed: text, at: Date.now() }]);
    if (fromBox) setDraft('');
    const reply = await act({ do: mode, tic: tic.id, text, ...(refs.length ? { attachments: refs } : {}), ...(chosen ? { skill: chosen.id } : {}), clientId: id, ...(cardBlock ? { card: cardBlock } : {}) });
    inFlight.current.delete(id);
    if (reply.ok) {
      // Still shown as sending until the view holds it: only then does the saved message take its place.
      setSending((now) => now.map((item) => (item.id === id ? { ...item, accepted: true } : item)));
      if (refs.length) attach.clear();
      if (chosen) setSkill(null);
      return;
    }
    setSending((now) => now.filter((item) => item.id !== id));
    // The card's line was not taken by Tic: it waits again for the next message.
    if (waitingCard && cardBlock) putBackCardLine(tic.id, waitingCard);
    const restored = fromBox && draftNow.current.trim() === '';
    if (restored) setDraft(text);
    setUnsent({ text, error: reply.error, restored, files: refs.length > 0 });
  };

  /** Drafts a reply into a how-to for the person to check. Only the Keep in the dialog saves it. */
  const saveAsSkill = async (entryId: string) => {
    setDrafting(entryId);
    const reply = await run({ do: 'skill.draft', tic: tic.id, entry: entryId });
    setDrafting(null);
    if (reply.ok && reply.draft) setDraftOf(reply.draft);
  };

  /** The one save: Keep, with the words the person checked. Returns the error to show, or null once kept. */
  const keepDraft = async (words: SkillWordsShape & { private?: boolean }): Promise<string | null> => {
    if (!draftOf) return null;
    const reply = await act({ do: 'skill.keep', tic: tic.id, draft: draftOf.draft, ...words });
    if (reply.ok) { setDraftOf(null); return null; }
    return reply.error;
  };

  const answer = async (approval: Approval, yes: boolean, remember: boolean, only?: string[]) => {
    setAnswering(approval.id);
    await run({ do: 'answer', tic: tic.id, approval: approval.id, yes, remember: remember || undefined, ...(only ? { only } : {}) });
    setAnswering(null);
  };

  // Messages that were still waiting come back to the box, to send again or delete.
  const stopTic = async () => {
    // Stop ends the app cards of this chat only: their calls stop and their frames are removed (B1).
    stopConversationLive(tic.id);
    const reply = await run({ do: 'stop', tic: tic.id });
    if (reply.ok && reply.returned?.length) setDraft([draftNow.current, ...reply.returned].filter(Boolean).join('\n'));
  };

  const editWords = (text: string) => {
    setDraft(text);
    box.current?.focus();
  };

  return (
    <section {...drop.handlers} aria-label={tic.name} className={`relative flex min-h-0 flex-1 flex-col bg-ink-950 ${className}`}>
      <DropCover over={drop.over} />
      <Header
        tic={tic}
        tics={view.tics}
        onPick={setPicked}
        onNew={() => setMaking(true)}
        onPanel={setPanel}
        paused={paused}
        onPause={() => void togglePause()}
        onFresh={() => setStarting(true)}
        onTalk={() => {
          setTalking(true);
          // A local speech model takes a while to load: start before the first words.
          void fetch('/api/speech/warm', { method: 'POST' }).catch(() => undefined);
        }}
        onHistory={() => setHistoryOpen(true)}
        busy={view.busy}
        live={reachable && !pausing}
        face={faceState}
        look={look}
        status={faceState === 'working' && going.length > 0 ? jobStatus(going) : STATUS_WORDS[faceState]}
      />
      {paused && (
        <div role="status" className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-warn/50 bg-warn/10 px-4 py-2.5">
          <p className="min-w-0 flex-1 text-[15px] leading-6 text-ink-100"><span className="font-semibold">Tic is paused.</span> It does nothing by itself and answers nothing until you resume.</p>
          <IconButton icon={Play} tone="go" filled className="!h-11 !w-11 shrink-0" label="Resume" tip="Resume Tic" busy={pausing} disabled={!reachable} onClick={() => void togglePause()} />
        </div>
      )}
      {!reachable && <p role="status" className="shrink-0 border-b border-warn/50 bg-warn/10 px-4 py-2 text-[13px] leading-5 text-ink-100">Your Mac is not reachable. Messages wait until it is.</p>}
      {unsent && (
        <div role="alert" className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-danger/50 bg-danger/10 px-4 py-2 text-[13px] leading-5 text-ink-100">
          <span className="min-w-0 flex-1">Not sent. {unsent.error}{unsent.restored ? ' Your words are back in the box.' : ''}</span>
          <IconButton icon={RotateCw} tone="go" className="!h-11 !w-11 shrink-0" label="Try again" tip="Try again" disabled={!reachable} onClick={() => void send(unsent.text, unsent.restored, unsent.files)} />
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
        <History name={tic.name} conversations={view.conversations ?? []} load={(id) => loadConversation(id).then((entries) => { if (entries !== null && entries !== 'gone') forgetCardLines(tic.id); return entries; })} onClose={() => setHistoryOpen(false)} onGone={() => void refresh()} />
      ) : (
        <>
          {entries.length === 0 && nextCheckWords(view.routines, Date.now()) && (
            <p className="shrink-0 px-4 pt-3 text-center text-[15px] leading-6 text-ink-300">{nextCheckWords(view.routines, Date.now())}</p>
          )}
          <div className="shrink-0 px-4 pt-2 empty:hidden">
            <UndoNotice undo={view.memoryUndo} onUndo={(token) => void run({ do: 'memory.undo', tic: tic.id, token })} />
          </div>
          <RecordingBanner tic={tic.id} recording={view.recording ?? null} act={run} onCheck={() => setRecordOpen(true)} />
          <Conversation
            conversation={tic.id}
            name={tic.name}
            entries={entries}
            approvals={view.approvals}
            questions={view.serverQuestions}
            onQuestion={(question, outcome, values) => void run({ do: 'question', tic: tic.id, question: question.id, outcome, ...(values ? { values: values as Record<string, string | number | boolean> } : {}) })}
            pending={pending}
            queued={queued.map((item) => ({ ...item, text: attachedLabel(item.text) }))}
            live={live}
            busy={view.busy}
            slow={slow}
            answering={answering}
            now={Date.now()}
            greeting={greetingOf(new Date().getHours())}
            face={{ state: faceState, colour, look }}
            settings={view.settings}
            onSettings={() => setPanel('settings')}
            onRate={(entryId, rating, reason) => void run({ do: 'feedback', tic: tic.id, entry: entryId, rating, ...(reason ? { reason } : {}) })}
            onAnswer={(approval, yes, remember, only) => void answer(approval, yes, remember, only)}
            onSuggest={(text) => editWords(text)}
            onChoose={(text) => void send(text, false)}
            onOwnAnswer={() => box.current?.focus()}
            onEdit={editWords}
            onRetry={(text) => void send(text, false)}
            onStop={() => void stopTic()}
            onUnqueue={(id) => void run({ do: 'unqueue', tic: tic.id, id })}
            onSaveSkill={(entryId) => void saveAsSkill(entryId)}
            onStartRecording={() => setRecordOpen(true)}
            savingSkill={drafting}
            onKeepFact={(factId) => void run({ do: 'learned.keep', tic: tic.id, id: factId })}
            onForgetFact={(factId) => void run({ do: 'learned.forget', tic: tic.id, id: factId })}
            onUseFile={(file) => void stageTicFile(file)}
            onPictureChange={(job, file) => {
              box.current?.insertText(job.prompt);
              void attach.add([file]);
            }}
            onPictureUse={(_job, file) => void attach.add([file])}
            onCardText={addCardText}
          />
          {view.private && <p className="shrink-0 px-4 pt-1 text-[13px] leading-5 text-ink-400">Private conversation: read only by the model on this Mac.</p>}
          {view.incognito && <p role="status" className="shrink-0 px-4 pt-1 text-[13px] leading-5 text-ink-300">Private chat: Tic does not learn from it or keep memories from it.</p>}
          <JobStrip jobs={view.jobs ?? []} live={reachable} onOpen={() => setPanel('jobs')} onStop={(id) => void run({ do: 'job.stop', tic: tic.id, id })} />
          <Composer
            ref={box}
            name={tic.name}
            draft={draft}
            setDraft={setDraft}
            busy={view.busy}
            live={reachable}
            transcribe={transcribe}
            attach={attach}
            onSend={(text) => void send(text, true)}
            onStop={() => void stopTic()}
            onRedirect={(text) => void send(text, true, true, 'redirect')}
            onRecording={setRecording}
            skills={view.skills ?? []}
            skill={skill}
            onSkill={setSkill}
          />
          {draftOf && (
            <SkillForm
              key={draftOf.draft}
              title="Keep this how-to?"
              description="Check the words. Nothing is kept until you tap Keep."
              initial={{ name: draftOf.name, when: draftOf.when, steps: draftOf.steps }}
              outside={draftOf.outside}
              private={draftOf.private}
              choosePrivate={draftOf.choosePrivate}
              note={draftOf.note}
              onSave={keepDraft}
              onClose={() => setDraftOf(null)}
            />
          )}
          {recordOpen && (
            <RecordDialog tic={tic} recording={view.recording ?? null} act={act} onDraft={(made) => { setRecordOpen(false); setDraftOf(made); }} onClose={() => setRecordOpen(false)} />
          )}
        </>
      )}
      {talking && (
        <VoiceMode
          transcribe={transcribe ?? sendToMac}
          say={async (text, heard) => {
            const reply = await act(heard ? { do: 'say', tic: tic.id, text, heard } : { do: 'say', tic: tic.id, text });
            return reply.ok ? { ok: true } : { ok: false, error: reply.error };
          }}
          liveText={live?.text ?? null}
          asked={entries.filter((entry) => entry.role === 'you').at(-1)?.text ?? null}
          reply={replyEntry ? { id: replyEntry.id, text: replyEntry.text } : null}
          busy={view.busy}
          waiting={asking}
          colour={colour}
          look={look}
          onClose={() => setTalking(false)}
        />
      )}
      {panel && (
        <TicPanel tab={panel} onTab={(next) => setPanel(next)} onWrite={(text) => { setPanel(null); setDraft(text); }} onClose={() => setPanel(null)} view={view} working={live} live={reachable} act={run} onNewTic={() => setMaking(true)} mac={endpoint === '/api/tic'} onExport={exportNow} onShowHow={() => { setPanel(null); setRecordOpen(true); }} />
      )}
      {making && <NewTicDialog act={run} onClose={() => setMaking(false)} onMade={(id) => { setMaking(false); setPicked(id); }} />}
      {starting && (
        <NewChatDialog
          busy={view.busy}
          onClose={() => setStarting(false)}
          onStart={(privateChat) => {
            setStarting(false);
            // The chat left behind keeps its waiting card line; the new chat must not send it with its first message.
            void run({ do: 'fresh', tic: tic.id, ...(privateChat ? { private: true } : {}) }).then((reply) => {
              if (reply.ok) forgetCardLines(tic.id);
            });
          }}
        />
      )}
    </section>
  );
}
