'use client';

import { Check, Lock, LoaderCircle, TriangleAlert, X } from 'lucide-react';
import { useLayoutEffect, useRef } from 'react';
import { Button } from '@/components/ui';
import { Words } from '@/components/phone/parts';
import type { Approval, Entry } from '@/lib/tic/types';
import { clockOf, EXAMPLES, KIND_WORDS, VIA_WORDS } from './labels';

/** What the person sees above the box: who decides what. Shown on every Tic, so it is never a surprise. */
export const TRUST_LINE = 'Tic asks before it acts. Private mail and messages are read only on this Mac.';

export interface ConversationProps {
  name: string;
  entries: Entry[];
  approvals: Approval[];
  busy: boolean;
  answering: string | null;
  onAnswer: (approval: Approval, yes: boolean, remember: boolean) => void;
  onSuggest: (text: string) => void;
}

/** The thread, newest at the bottom. Stays at the bottom while the person is already there. */
export function Conversation({ name, entries, approvals, busy, answering, onAnswer, onSuggest }: ConversationProps) {
  const box = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const nearEnd = useRef(true);
  const count = entries.length + approvals.length;

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    if (nearEnd.current) end.current?.scrollIntoView?.({ block: 'end' });
  }, [count, busy]);

  const follow = () => {
    const el = box.current;
    if (el) nearEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
  };

  const empty = entries.length === 0 && approvals.length === 0;
  return (
    <div ref={box} onScroll={follow} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-4 pt-3">
      <p className="mb-4 text-center text-[13px] leading-5 text-ink-400">{TRUST_LINE}</p>
      {empty ? (
        <div className="mx-auto max-w-sm space-y-3 pt-6 text-center">
          <p className="text-base font-semibold text-ink-100">Say what you need from {name}.</p>
          <p className="text-[15px] leading-6 text-ink-300">Tic can remind you, keep a list, check things at set times and ask before it sends or buys anything.</p>
          <p className="pt-2 text-[13px] text-ink-400">Try one of these</p>
          <ul className="flex flex-col gap-2">
            {EXAMPLES.map((text) => (
              <li key={text}>
                <button type="button" onClick={() => onSuggest(text)} className="ui-target min-h-11 w-full rounded-2xl border border-ink-700 px-4 text-left text-[15px] leading-6 text-ink-100 active:bg-ink-850">{text}</button>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <ol className="space-y-3" aria-label="Conversation">
          {entries.map((entry) => <li key={entry.id}><Bubble entry={entry} /></li>)}
          {approvals.map((approval) => (
            <li key={approval.id}>
              <ApprovalCard approval={approval} busy={answering === approval.id} disabled={answering !== null && answering !== approval.id} onAnswer={onAnswer} />
            </li>
          ))}
        </ol>
      )}
      {busy && <p role="status" className="mt-3 flex items-center gap-2 text-[15px] text-ink-300"><LoaderCircle size={18} aria-hidden className="animate-spin text-accent" />{name} is working on it.</p>}
      <div ref={end} />
    </div>
  );
}

function Bubble({ entry }: { entry: Entry }) {
  if (entry.role === 'note') {
    return (
      <p className={`mx-auto max-w-xs text-center text-[13px] leading-5 ${entry.failed ? 'text-danger' : 'text-ink-400'}`}>{entry.failed && <TriangleAlert size={14} aria-hidden className="mr-1 inline align-[-2px]" />}{entry.text}</p>
    );
  }
  const yours = entry.role === 'you';
  const meta = [clockOf(entry.at), entry.via && VIA_WORDS[entry.via], entry.private ? 'Read only on this Mac' : null, entry.untrusted ? 'Words from someone else' : null].filter(Boolean).join(' · ');
  return (
    <div className={`flex flex-col ${yours ? 'items-end' : 'items-start'}`}>
      {/* Your words as typed; Tic's with their formatting. No picture is ever loaded: its address could carry data out. */}
      <div className={`max-w-[86%] break-words rounded-2xl px-4 py-2.5 text-[16px] leading-6 text-ink-100 ${yours ? 'whitespace-pre-wrap rounded-br-md bg-accent/15' : 'rounded-bl-md border border-ink-700 bg-ink-900'} ${entry.failed ? 'text-danger' : ''}`}>
        {yours ? entry.text : <Words text={entry.text} showAddress />}
      </div>
      <p className="mt-1 flex items-center gap-1 px-1 text-[13px] leading-5 text-ink-400">
        {entry.private && <Lock size={12} aria-hidden />}
        <span>{meta}</span>
      </p>
    </div>
  );
}

function ApprovalCard({ approval, busy, disabled, onAnswer }: { approval: Approval; busy: boolean; disabled: boolean; onAnswer: ConversationProps['onAnswer'] }) {
  const lock = busy || disabled;
  return (
    <section role="group" aria-label="Waiting for your yes" className="rounded-2xl border border-warn/60 bg-warn/10 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded-md border border-warn/60 px-2 py-0.5 text-[13px] font-semibold leading-5 text-warn">{KIND_WORDS[approval.kind]}</span>
        <p className="text-[13px] font-semibold text-warn">Waiting for your yes</p>
      </div>
      <p className="mt-2 whitespace-pre-wrap break-words text-[16px] leading-6 text-ink-100">{approval.preview}</p>
      <p className="mt-2 text-[15px] leading-6 text-ink-300"><span className="font-medium text-ink-200">Why: </span>{approval.why}</p>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button tone="good" filled icon={Check} className="min-h-11 flex-1 justify-center" busy={busy} disabled={disabled} onClick={() => onAnswer(approval, true, false)}>Approve</Button>
        <Button tone="stop" icon={X} className="min-h-11 flex-1 justify-center" disabled={lock} onClick={() => onAnswer(approval, false, false)}>Decline</Button>
        {approval.canRemember && (
          <Button tone="go" className="min-h-11 w-full justify-center" disabled={lock} onClick={() => onAnswer(approval, true, true)}>
            <span className="min-w-0 truncate">{approval.target ? `Always for ${approval.target}` : 'Always for this'}</span>
          </Button>
        )}
      </div>
    </section>
  );
}
