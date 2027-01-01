'use client';

import { Words } from '@/components/phone/parts';
import { ArrowDown, Check, LoaderCircle, Square, TriangleAlert, X } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Button, IconButton } from '@/components/ui';
import type { Approval, ScreenQuestion } from '@/lib/tic/types';
import { ServerQuestionForm } from '@/components/code-space/ServerQuestionForm';
import { Face, type FaceLook, type FaceState } from './Face';
import { approvalWords, clockOf } from './labels';
import { LiveReply } from './LiveReply';
import type { ChoiceEntry, LiveTurn, Queued } from './liveTypes';
import { Starters } from './Starters';
import { ThreadItems, type ThreadActions } from './Thread';
import type { DraftUndo } from '@/components/chat/AppCard';
import type { TicSettings } from '@/lib/tic/types';
import { PictureProgress } from '@/components/media/PictureProgress';
import type { JobView } from '@/lib/media/jobView';

/** What the person sees above the box: who decides what. Shown on every Tic, so it is never a surprise. */
export const TRUST_LINE = 'Tic asks before it acts. Private mail and messages are read only on this Mac.';

export interface PendingMessage {
  id: string;
  text: string;
}

export interface ConversationProps {
  /** The chat's id: its app cards are stopped by its own Stop (lib/mcpApps/liveCards.ts). */
  conversation?: string;
  name: string;
  entries: ChoiceEntry[];
  approvals: Approval[];
  pending: PendingMessage[];
  queued: Queued[];
  live: LiveTurn | null;
  /** Change it and Use it on a picture line: the picture goes to the message box. */
  onPictureChange?: (job: JobView, file: File) => void;
  onPictureUse?: (job: JobView, file: File) => void;
  /** Text a card in the chat adds to the message box, on a new line. It is never sent by the card. */
  onCardText?: (text: string) => DraftUndo | void;
  busy: boolean;
  /** No progress for a while: say so and offer Stop. */
  slow: boolean;
  answering: string | null;
  now: number;
  greeting: string;
  face: { state: FaceState; colour: string; look: FaceLook };
  /** `only` is set for a request with several recipients: the ones still ticked. */
  onAnswer: (approval: Approval, yes: boolean, remember: boolean, only?: string[]) => void;
  /** A tool server's questions waiting on the screen, and how the person answered one: its values, skip, or stop. */
  questions?: ScreenQuestion[];
  onQuestion?: (question: ScreenQuestion, outcome: 'accept' | 'skip' | 'stop', values?: Record<string, unknown>) => void;
  onSuggest: (text: string) => void;
  onChoose: (text: string) => void;
  onOwnAnswer: () => void;
  onEdit: (text: string) => void;
  onRetry: (text: string) => void;
  onStop: () => void;
  onUnqueue: (id: string) => void;
  /** Hides the actions that need Tic to act: used for past conversations. */
  readOnly?: boolean;
  /** Starters on an empty conversation need the Tic's connections; without them no starters show. */
  settings?: Pick<TicSettings, 'apple' | 'google'>;
  onSettings?: () => void;
  /** Marks one of Tic's replies good or bad. */
  onRate?: ThreadActions['onRate'];
  /** Drafts a reply into a saved how-to, and the reply being drafted. */
  onSaveSkill?: ThreadActions['onSaveSkill'];
  onStartRecording?: ThreadActions['onStartRecording'];
  savingSkill?: string | null;
  onKeepFact?: ThreadActions['onKeepFact'];
  onForgetFact?: ThreadActions['onForgetFact'];
  onUseFile?: ThreadActions['onUseFile'];
}

/** The thread, newest at the bottom. Follows new text only while the person is already at the bottom; otherwise offers "Latest". */
export function Conversation(props: ConversationProps) {
  const { name, entries, approvals, pending, queued, live, busy, slow, answering, now, greeting, face } = props;
  const box = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const nearEnd = useRef(true);
  const lastTop = useRef(0);
  const words = useRef<HTMLDivElement>(null);
  const [behind, setBehind] = useState(false);
  const size = entries.length + approvals.length + pending.length + queued.length;
  const growth = `${live?.text.length ?? 0}:${live?.steps.length ?? 0}`;
  // A new approval is announced once, in a polite line beside the list. Approvals already here when the page opens are not.
  const [seenApprovals, setSeenApprovals] = useState<string[]>(() => approvals.map((approval) => approval.id));
  const [notice, setNotice] = useState('');
  const freshApprovals = approvals.filter((approval) => !seenApprovals.includes(approval.id));
  if (freshApprovals.length > 0) {
    const first = freshApprovals[0]!;
    setSeenApprovals([...seenApprovals, ...freshApprovals.map((approval) => approval.id)]);
    setNotice(`Tic is waiting for your yes. ${approvalWords(first).kind}: ${first.preview.split('\n')[0]}`);
  }

  useLayoutEffect(() => {
    if (nearEnd.current) {
      end.current?.scrollIntoView?.({ block: 'end' });
      setBehind(false);
    } else {
      setBehind(true);
    }
  }, [size, growth]);

  // Sending is asking to see the answer, wherever the person had scrolled to.
  const sent = pending.length;
  const sentBefore = useRef(sent);
  useLayoutEffect(() => {
    if (sent > sentBefore.current) {
      nearEnd.current = true;
      setBehind(false);
      end.current?.scrollIntoView?.({ block: 'end' });
    }
    sentBefore.current = sent;
  }, [sent]);

  // A diagram or a picture takes its height only once it is drawn. Without this the newest words were pushed out of sight.
  useEffect(() => {
    if (!words.current || typeof ResizeObserver === 'undefined') return undefined;
    const grown = new ResizeObserver(() => { if (nearEnd.current) end.current?.scrollIntoView?.({ block: 'end' }); });
    grown.observe(words.current);
    return () => grown.disconnect();
  }, []);

  const follow = () => {
    const el = box.current;
    if (!el) return;
    // Only scrolling up is leaving the end: words that grow below leave the position where it was.
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 120) {
      nearEnd.current = true;
      setBehind(false);
    } else if (el.scrollTop < lastTop.current - 1) nearEnd.current = false;
    lastTop.current = el.scrollTop;
  };

  const latest = () => {
    nearEnd.current = true;
    setBehind(false);
    end.current?.scrollIntoView?.({ block: 'end' });
  };

  // The note that a new conversation began is not something to read: the greeting shows until there are words.
  const empty = entries.every((entry) => 'fresh' in entry && entry.fresh === true) && approvals.length === 0 && pending.length === 0 && !live && queued.length === 0 && (props.questions ?? []).length === 0;
  const thread = { conversation: props.conversation, readOnly: props.readOnly, busy, now, name, onEdit: props.onEdit, onRetry: props.onRetry, onChoose: props.onChoose, onOwnAnswer: props.onOwnAnswer, onRate: props.onRate, onStartRecording: props.onStartRecording, onCardText: props.onCardText, onSaveSkill: props.onSaveSkill, savingSkill: props.savingSkill, onKeepFact: props.onKeepFact, onForgetFact: props.onForgetFact, onUseFile: props.onUseFile, onPictureChange: props.onPictureChange, onPictureUse: props.onPictureUse };
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div ref={box} onScroll={follow} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-4 pt-3">
        <p className="mb-4 text-center text-[13px] leading-5 text-ink-400">{TRUST_LINE}</p>
        <div ref={words}>
        {empty ? (
          <div className="mx-auto flex w-full max-w-sm flex-col items-center space-y-2 pt-2 text-center">
            <Face state={face.state} colour={face.colour} look={face.look} size={64} name={name} />
            <p className="text-[18px] font-semibold leading-6 text-ink-100">{greeting}.</p>
            <p className="text-[15px] leading-6 text-ink-300">Tic can remind you, keep a list and check things, and asks before it sends or buys.</p>
            {props.settings && props.onSettings && (
              <Starters settings={props.settings} onFill={props.onSuggest} onSend={props.onChoose} onSettings={props.onSettings} />
            )}
          </div>
        ) : (
          <ol className="space-y-3" aria-label="Conversation">
            <ThreadItems entries={entries} {...thread} />
            {approvals.map((approval) => (
              <li key={approval.id}>
                <ApprovalCard approval={approval} now={now} busy={answering === approval.id} disabled={answering !== null && answering !== approval.id} onAnswer={props.onAnswer} />
              </li>
            ))}
            {(props.questions ?? []).map((question) => (
              <li key={`question-${question.id}`}>
                <ScreenQuestionCard question={question} onQuestion={props.onQuestion} />
              </li>
            ))}
            {pending.map((item) => (
              <li key={item.id} className="flex flex-col items-end">
                <div className="max-w-[86%] break-words rounded-2xl rounded-br-md bg-accent/15 px-4 py-2.5 text-[16px] leading-6 text-ink-100 [&_p]:whitespace-pre-wrap"><Words text={item.text} asTyped /></div>
                <p className="mt-1 px-1 text-[13px] leading-5 text-ink-400">Sending</p>
              </li>
            ))}
            {live && (
              <li>
                <LiveReply name={name} live={live} state={face.state} colour={face.colour} look={face.look} />
              </li>
            )}
            {live?.jobs?.filter((jobId) => !entries.some((entry) => entry.files?.some((file) => file.job === jobId)))?.map((jobId) => (
              <li key={jobId} className="max-w-[86%]">
                <PictureProgress jobId={jobId} onChangeIt={props.onPictureChange} onUse={props.onPictureUse} />
              </li>
            ))}
            {queued.map((item) => (
              <li key={item.id} className="flex flex-col items-end">
                <div className="max-w-[86%] break-words rounded-2xl rounded-br-md border border-dashed border-accent/60 px-4 py-2.5 text-[16px] leading-6 text-ink-100 [&_p]:whitespace-pre-wrap">
                  <span className="sr-only">You said, queued: </span>
                  <Words text={item.text} asTyped />
                </div>
                <p className="mt-1 flex items-center gap-2 px-1 text-[13px] leading-5 text-ink-400">
                  <span>Queued. Sent when {name} finishes. {clockOf(item.at)}</span>
                </p>
                {!props.readOnly && (
                  <IconButton icon={X} tone="stop" className="mt-1 !h-11 !w-11" label={`Remove queued message: ${item.text}`} tip="Remove" onClick={() => props.onUnqueue(item.id)} />
                )}
              </li>
            ))}
          </ol>
        )}
        </div>
        <p role="status" className="sr-only">{notice}</p>
        {busy && !live && !empty && (
          <p role="status" className="mt-3 flex items-center gap-2 text-[15px] text-ink-300">
            <LoaderCircle size={18} aria-hidden className="motion-safe:animate-spin text-accent" />
            {name} is working on it.
          </p>
        )}
        {busy && slow && (
          <div role="status" className="mt-3 flex flex-wrap items-center gap-2 rounded-2xl border border-warn/50 bg-warn/10 px-4 py-3">
            <TriangleAlert size={18} aria-hidden className="shrink-0 text-warn" />
            <p className="min-w-0 flex-1 text-[15px] leading-6 text-ink-100">{name} is taking a while. You can stop it and ask again.</p>
            <IconButton icon={Square} label="Stop" tip="Stop" tone="stop" filled className="!h-11 !w-11" onClick={props.onStop} />
          </div>
        )}
        <div ref={end} />
        {behind && (
          <div className="sticky bottom-2 flex justify-center pt-2">
            <IconButton icon={ArrowDown} tone="go" filled className="!h-11 !w-11 shadow-lg" label="Jump to the latest message" tip="Latest" onClick={latest} />
          </div>
        )}
      </div>
    </div>
  );
}

/** A tool server's question, as a card: the app's words, the fields it needs, Send and Skip. Several fields do not block other questions. */
function ScreenQuestionCard({ question, onQuestion }: { question: ScreenQuestion; onQuestion?: ConversationProps['onQuestion'] }) {
  return (
    <div className="rounded-2xl border border-ink-600 bg-ink-900 p-4">
      <ServerQuestionForm
        question={{ server: question.server, message: question.prompt, fields: question.fields }}
        disabled={!onQuestion}
        labels={{ send: 'Send', decline: 'Skip' }}
        onSend={(values) => onQuestion?.(question, 'accept', values)}
        onDecline={() => onQuestion?.(question, 'skip')}
      />
    </div>
  );
}

function ApprovalCard({ approval, now, busy, disabled, onAnswer }: { approval: Approval; now: number; busy: boolean; disabled: boolean; onAnswer: ConversationProps['onAnswer'] }) {
  const lock = busy || disabled;
  const previewId = useId();
  // A request to several people starts with all of them ticked. Only the ticked ones are sent to the server, which checks them.
  const picks = approval.picks;
  const [ticked, setTicked] = useState<string[]>(() => picks ?? []);
  const chosen = picks?.filter((address) => ticked.includes(address));
  const everyone = !chosen || chosen.length === picks!.length;
  const toggle = (address: string) => setTicked((now) => (now.includes(address) ? now.filter((item) => item !== address) : [...now, address]));
  return (
    <section role="group" aria-labelledby={previewId} className="rounded-2xl border border-warn/60 bg-warn/10 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded-md border border-warn/60 px-2 py-0.5 text-[13px] font-semibold leading-5 text-warn">{approvalWords(approval).kind}</span>
        <p className="text-[13px] font-semibold text-warn">Waiting for your yes</p>
      </div>
      <p id={previewId} className="mt-2 whitespace-pre-wrap break-words text-[16px] leading-6 text-ink-100">{approval.preview}</p>
      <p className="mt-2 text-[15px] leading-6 text-ink-300"><span className="font-medium text-ink-200">Why: </span>{approval.why}</p>
      <p className="mt-2 text-[13px] leading-5 text-ink-300">{approval.expiresAt <= now ? 'This has expired.' : `Lapses at ${clockOf(approval.expiresAt)} if not answered.`}</p>
      {picks && (
        <fieldset className="mt-3">
          <legend className="text-[13px] font-medium leading-5 text-ink-300">Send to. Untick anyone to leave them out.</legend>
          <ul className="mt-1 space-y-1">
            {picks.map((address) => (
              <li key={address}>
                <label className="flex min-h-11 cursor-pointer items-center gap-3 text-[15px] leading-6 text-ink-100">
                  <input type="checkbox" className="h-5 w-5 shrink-0 accent-accent" checked={ticked.includes(address)} disabled={lock} onChange={() => toggle(address)} />
                  <span className="min-w-0 break-all">{address}</span>
                </label>
              </li>
            ))}
          </ul>
        </fieldset>
      )}
      <div className="mt-4 flex flex-wrap gap-2">
        <Button tone="good" filled icon={Check} className="min-h-11 justify-center" busy={busy} disabled={disabled || chosen?.length === 0} onClick={() => onAnswer(approval, true, false, chosen)}>{approvalWords(approval).yes}</Button>
        <Button tone="stop" icon={X} className="min-h-11 justify-center" disabled={lock} onClick={() => onAnswer(approval, false, false)}>Decline</Button>
        {approval.canRemember && (
          <Button tone="go" className="min-h-11 w-full justify-center" disabled={lock || !everyone} onClick={() => onAnswer(approval, true, true, chosen)}>
            <span className="min-w-0 truncate">{approval.target ? `Always for ${approval.target}` : 'Always for this'}</span>
          </Button>
        )}
      </div>
    </section>
  );
}
