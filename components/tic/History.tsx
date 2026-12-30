'use client';

import { ChevronLeft, MessageSquareText, RotateCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { IconButton } from '@/components/ui';
import { whenOf } from './labels';
import type { ChoiceEntry, ConversationSummary } from './liveTypes';
import { ThreadItems } from './Thread';

export interface HistoryProps {
  name: string;
  conversations: ConversationSummary[];
  load: (id: string) => Promise<ChoiceEntry[] | 'gone' | null>;
  onClose: () => void;
  /** Called when a conversation turns out not to be there, so the list is read again. */
  onGone?: () => void;
}

interface Opened {
  id: string;
  title: string;
  entries: ChoiceEntry[] | null;
  /** The conversation could not be read: it is not empty, so say so and offer to try again. */
  failed?: boolean;
  /** It is not here any more: said plainly, and the list is read again. */
  gone?: boolean;
}

/** Past conversations, read only. Pick one to read it; nothing here can be answered or changed. */
export function History({ name, conversations, load, onClose, onGone }: HistoryProps) {
  const [opened, setOpened] = useState<Opened | null>(null);
  const now = Date.now();

  useEffect(() => {
    if (!opened || opened.entries !== null || opened.failed) return;
    let cancelled = false;
    void load(opened.id).then((entries) => {
      if (cancelled) return;
      if (entries === 'gone') onGone?.();
      setOpened((current) => {
        if (!current || current.id !== opened.id) return current;
        if (entries === 'gone') return { ...current, entries: null, gone: true };
        return Array.isArray(entries) ? { ...current, entries } : { ...current, entries: null, failed: true };
      });
    });
    return () => { cancelled = true; };
  }, [load, onGone, opened]);

  if (opened) {
    return (
      <section aria-label={`Past conversation: ${opened.title}`} className="flex min-h-0 flex-1 flex-col">
        <div className="flex shrink-0 items-center gap-2 border-b border-ink-700 px-3 py-2">
          <IconButton icon={ChevronLeft} label="All conversations" tip="All conversations" className="!h-11 !w-11" onClick={() => setOpened(null)} />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-4 pt-3">
          <p className="mb-3 text-center text-[13px] leading-5 text-ink-400">Read only. Nothing here can be answered or changed.</p>
          <h3 className="mb-3 text-center text-[15px] font-semibold text-ink-100">{opened.title}</h3>
          {opened.gone ? (
            <p role="alert" className="text-center text-[15px] leading-6 text-ink-100">That conversation is no longer here. Pick another from the list.</p>
          ) : opened.failed ? (
            <div role="alert" className="flex flex-col items-center gap-3 text-center">
              <p className="text-[15px] leading-6 text-ink-100">Could not open that conversation. Check the connection, then try again.</p>
              <IconButton icon={RotateCw} tone="go" className="!h-11 !w-11" label="Try again" tip="Try again" onClick={() => setOpened({ ...opened, entries: null, failed: false })} />
            </div>
          ) : opened.entries === null ? (
            <p role="status" className="text-center text-[15px] text-ink-300">Opening the conversation.</p>
          ) : opened.entries.length === 0 ? (
            <p className="text-center text-[15px] text-ink-300">Nothing is left in this conversation.</p>
          ) : (
            <ol className="space-y-3" aria-label="Conversation">
              <ThreadItems entries={opened.entries} readOnly now={now} name={name} />
            </ol>
          )}
        </div>
      </section>
    );
  }

  return (
    <section aria-label="History" className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-ink-700 px-3 py-2">
        <IconButton icon={ChevronLeft} label={`Back to ${name}`} tip={`Back to ${name}`} className="!h-11 !w-11" onClick={onClose} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-4 pt-3">
        <h2 className="mb-1 text-[18px] font-semibold leading-6 text-ink-100">History</h2>
        <p className="mb-4 text-[13px] leading-5 text-ink-400">Past conversations with {name}. Read only.</p>
        {conversations.length === 0 ? (
          <p className="rounded-2xl border border-dashed border-ink-600 p-4 text-[15px] leading-6 text-ink-300">No past conversations yet. A new one starts when you choose New conversation.</p>
        ) : (
          <ul className="divide-y divide-ink-700 rounded-2xl border border-ink-700">
            {conversations.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  onClick={() => setOpened({ id: item.id, title: item.title, entries: null })}
                  className="ui-target flex min-h-11 w-full items-start gap-3 px-4 py-3 text-left active:bg-ink-850"
                >
                  <MessageSquareText size={18} aria-hidden className="mt-1 shrink-0 text-ink-400" />
                  <span className="min-w-0 flex-1">
                    <span className="block break-words text-[15px] leading-6 text-ink-100">{item.title}</span>
                    <span className="block text-[13px] leading-5 text-ink-400">{whenOf(item.at, now)} · {item.count} {item.count === 1 ? 'message' : 'messages'}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
