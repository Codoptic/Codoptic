'use client';

import { useState } from 'react';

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

/**
 * The messages typed while the agent was busy, which it reads when it finishes its current step. They stay editable until
 * then: a typo or a change of mind should not need the Stop button.
 */
export function QueuedMessages({ messages, onEdit, onRemove }: QueuedMessagesProps) {
  const [editing, setEditing] = useState<{ id: string; draft: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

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
    <div className="flex-shrink-0 border-t border-[#242424] bg-[#0d1117] px-2 py-1.5 font-sans text-[11px] text-[#c9d1d9]">
      {messages.length ? (
        <>
          <div className="mb-1 text-[10px] uppercase tracking-wide text-[#8b949e]">Queued. Sent when the agent finishes its current step.</div>
          <ul className="flex flex-col gap-1">
            {messages.map((message) => (
              <li key={message.id} className="rounded-md border border-[#30363d] bg-[#161b22] px-2 py-1">
                {editing?.id === message.id ? (
                  <div className="flex flex-col gap-1">
                    <textarea
                      autoFocus
                      aria-label="Queued message text"
                      value={editing.draft}
                      rows={2}
                      onChange={(event) => setEditing({ id: message.id, draft: event.target.value })}
                      onKeyDown={(event) => {
                        if (event.key === 'Escape') setEditing(null);
                        if (event.key === 'Enter' && !event.shiftKey) {
                          event.preventDefault();
                          void save();
                        }
                      }}
                      className="w-full resize-none rounded border border-[#30363d] bg-[#0d1117] p-1 text-[11px] text-[#e6edf3] outline-none focus:border-[#58a6ff]"
                    />
                    <div className="flex justify-end gap-1">
                      <button type="button" onClick={() => setEditing(null)} className="rounded px-1.5 py-0.5 text-[#8b949e] hover:bg-[#21262d]">
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={() => void save()}
                        disabled={busy || !editing.draft.trim()}
                        className="rounded bg-[#238636] px-1.5 py-0.5 text-white hover:bg-[#2ea043] disabled:opacity-50"
                      >
                        Save
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-start gap-2">
                    <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">{message.text}</span>
                    <button
                      type="button"
                      aria-label={`Edit queued message: ${message.text}`}
                      onClick={() => {
                        setNotice(null);
                        setEditing({ id: message.id, draft: message.text });
                      }}
                      className="rounded px-1 text-[#8b949e] hover:bg-[#21262d] hover:text-[#c9d1d9]"
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      aria-label={`Remove queued message: ${message.text}`}
                      onClick={() => void remove(message.id)}
                      disabled={busy}
                      className="rounded px-1 text-[#8b949e] hover:bg-[#21262d] hover:text-[#ffa198] disabled:opacity-50"
                    >
                      Remove
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {notice ? (
        <div role="status" className="mt-1 text-[#d29922]">
          {notice}
        </div>
      ) : null}
    </div>
  );
}
