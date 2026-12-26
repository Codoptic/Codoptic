'use client';

import { Check, Pencil, Trash2, X } from 'lucide-react';
import { Button, IconButton } from '@/components/ui';
import { useEffect, useState } from 'react';

export interface QueuedMessage {
  id: string;
  text: string;
}

type Outcome = { ok: boolean; error?: string; gone?: boolean };

interface QueuedMessagesProps {
  messages: QueuedMessage[];
  /** Saves the new text. `gone` in the answer means the agent already read the message. */
  onEdit: (id: string, text: string) => Promise<Outcome>;
  onRemove: (id: string) => Promise<Outcome>;
}

const GONE_NOTICE = 'The agent already read this message, so it could not be changed.';
/** A removed message is held this long, with Undo, before it leaves the queue. */
const UNDO_MS = 5000;

/**
 * The messages typed while the agent was busy, which it reads when it finishes its current step. They stay editable until
 * then: a typo or a change of mind should not need the Stop button.
 */
export function QueuedMessages({ messages, onEdit, onRemove }: QueuedMessagesProps) {
  const [editing, setEditing] = useState<{ id: string; draft: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [removing, setRemoving] = useState<QueuedMessage | null>(null);
  // The removal is sent only after the undo window, so a mistap costs nothing. A message left mid-window is still queued.
  useEffect(() => {
    if (!removing) return;
    const timer = window.setTimeout(() => {
      setRemoving(null);
      void remove(removing.id);
    }, UNDO_MS);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [removing]);
  const shown = messages.filter((message) => message.id !== removing?.id);

  if (!messages.length && !notice) return null;

  const save = async () => {
    if (!editing || !editing.draft.trim() || busy) return;
    setBusy(true);
    setNotice(null);
    const outcome = await onEdit(editing.id, editing.draft.trim());
    setBusy(false);
    if (outcome.ok) {
      setEditing(null);
      return;
    }
    if (outcome.gone) {
      setEditing(null);
      setNotice(GONE_NOTICE);
      return;
    }
    // The text stays in the box so nothing typed is lost.
    setNotice(outcome.error || 'The message could not be changed.');
  };

  const remove = async (id: string) => {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    const outcome = await onRemove(id);
    setBusy(false);
    if (outcome.ok) return;
    setNotice(outcome.gone ? GONE_NOTICE : outcome.error || 'The message could not be removed.');
  };

  return (
    <div className="shrink-0 border-t border-ink-700 bg-ink-900">
      <div className="mx-auto w-full max-w-[780px] px-3 py-2 text-[13px] text-ink-200 sm:px-6">
        {removing ? (
          <p role="status" className="flex flex-wrap items-center gap-x-3 py-1 text-ink-400">
            <span>Message removed.</span>
            <Button onClick={() => setRemoving(null)}>Undo</Button>
          </p>
        ) : null}
        {shown.length ? (
          <>
            <p className="text-ink-400">Waiting. The agent reads these after its current step.</p>
            <ul>
              {shown.map((message) => (
                <li key={message.id} className="flex items-start gap-1 border-b border-ink-700 py-1 last:border-0">
                  {editing?.id === message.id ? (
                    <>
                      <textarea
                        autoFocus
                        aria-label="Queued message text"
                        value={editing.draft}
                        rows={2}
                        onChange={(event) => setEditing({ id: message.id, draft: event.target.value })}
                        onKeyDown={(event) => {
                          if (event.key === 'Escape') setEditing(null);
                          if (event.key === 'Enter' && !event.shiftKey && !window.matchMedia?.('(pointer: coarse)').matches) {
                            event.preventDefault();
                            void save();
                          }
                        }}
                        className="min-w-0 flex-1 resize-none rounded-md border border-ink-700 bg-ink-950 px-2 py-1 text-ink-100"
                      />
                      <IconButton icon={X} label="Cancel" size="sm" onClick={() => setEditing(null)} />
                      <IconButton icon={Check} label="Save" tone="good" size="sm" disabled={busy || !editing.draft.trim()} onClick={() => void save()} />
                    </>
                  ) : (
                    <>
                      <span className="min-w-0 flex-1 whitespace-pre-wrap break-words py-1.5">{message.text}</span>
                      <IconButton
                        icon={Pencil}
                        label={`Edit queued message: ${message.text}`}
                        tip="Edit"
                        tone="change"
                        size="sm"
                        onClick={() => {
                          setNotice(null);
                          setEditing({ id: message.id, draft: message.text });
                        }}
                      />
                      <IconButton icon={Trash2} label={`Remove queued message: ${message.text}`} tip="Remove" tone="stop" size="sm" disabled={busy} onClick={() => setRemoving(message)} />
                    </>
                  )}
                </li>
              ))}
            </ul>
          </>
        ) : null}
        {notice ? <p role="status" className="text-warn">{notice}</p> : null}
      </div>
    </div>
  );
}
