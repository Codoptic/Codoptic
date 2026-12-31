'use client';

import { Download, Lock, Pencil, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Button, IconButton } from '@/components/ui';
import { MarkdownRenderer } from '@/components/markdown/MarkdownRenderer';
import { field } from '@/components/ui/Field';
import type { MemoryItem, TicProfile } from '@/lib/tic/types';
import { EmptyNote, type Act } from './shared';

/** What Tic remembers. The person can change or forget any of it, and download it with the current conversation. */
export function MemoryPanel({ tic, memory, live, act, onExport }: { tic: TicProfile; memory: MemoryItem[]; live: boolean; act: Act; onExport: () => void }) {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 flex-1 text-[13px] leading-5 text-ink-400">Download your memories and this chat as a Markdown file. Words from outside are marked.</p>
        <IconButton icon={Download} className="!h-11 !w-11" label="Export memories and chat" tip="Download memories and this chat" onClick={onExport} />
      </div>
      {memory.length === 0 ? (
        <EmptyNote>Tic remembers what you tell it, and what you confirm. Nothing is stored yet. Try: “Remember that I like the 7 am train.”</EmptyNote>
      ) : (
        <ul aria-label="Memory" className="space-y-3">
          {memory.map((item) => <MemoryRow key={item.id} tic={tic} item={item} newer={item.replacedBy ? memory.find((entry) => entry.id === item.replacedBy) : undefined} live={live} act={act} />)}
        </ul>
      )}
    </div>
  );
}

/** Where the memory came from, in the person's words. What Tic read elsewhere waits for a Keep. */
function originWords(item: MemoryItem): string {
  if (item.replacedBy) return 'Replaced · not used';
  if (item.origin === 'you') return 'Confirmed · You told Tic';
  if (item.origin === 'outside') return 'Tic read this in words someone else wrote';
  const noted = item.private ? 'Tic noted this from your mail, messages or files' : 'Tic noted this from a conversation';
  return `Not confirmed yet · ${noted}`;
}

function MemoryRow({ tic, item, newer, live, act }: { tic: TicProfile; item: MemoryItem; newer?: MemoryItem; live: boolean; act: Act }) {
  const [editing, setEditing] = useState(false);
  const [words, setWords] = useState(item.text);
  const [forgetting, setForgetting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const save = async () => {
    if (!words.trim()) { setProblem('Write something, or forget it instead.'); return; }
    setBusy(true);
    const reply = await act({ do: 'memory.edit', tic: tic.id, id: item.id, text: words.trim() });
    setBusy(false);
    if (reply.ok) setEditing(false);
    else setProblem(reply.error);
  };
  const forget = async () => {
    setBusy(true);
    const reply = await act({ do: 'memory.forget', tic: tic.id, id: item.id });
    setBusy(false);
    if (!reply.ok) setProblem(reply.error);
  };
  // The person has read it and says it is right, which makes it their own.
  const keep = async () => {
    setBusy(true);
    const reply = await act({ do: 'memory.confirm', tic: tic.id, id: item.id });
    setBusy(false);
    if (!reply.ok) setProblem(reply.error);
  };

  // An older fact is put back in use; the one that took its place becomes the history.
  const restore = async () => {
    setBusy(true);
    const reply = await act({ do: 'memory.restore', tic: tic.id, id: item.id });
    setBusy(false);
    if (!reply.ok) setProblem(reply.error);
  };

  return (
    <li className={`rounded-2xl border border-ink-700 p-3.5 ${item.replacedBy ? 'opacity-70' : ''}`}>
      {editing ? (
        <div className="space-y-2">
          <label className="block">
            <span className="sr-only">Change this memory</span>
            <textarea value={words} onChange={(event) => setWords(event.target.value)} rows={3} maxLength={2000} className={`${field} block min-h-11 w-full resize-y py-2`} />
          </label>
          <div className="flex justify-end gap-2">
            <Button className="min-h-11" onClick={() => { setEditing(false); setWords(item.text); setProblem(null); }} disabled={busy}>Cancel</Button>
            <Button tone="good" filled className="min-h-11" busy={busy} onClick={() => void save()}>Save</Button>
          </div>
        </div>
      ) : (
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <MarkdownRenderer markdown={item.text} className="text-ink-100" contentClassName="text-base leading-6" asTyped />
            <p className="mt-1 flex flex-wrap items-center gap-x-2 text-[13px] leading-5 text-ink-400">
              <span>{originWords(item)}</span>
              {item.private && <span className="inline-flex items-center gap-1"><Lock size={12} aria-hidden />Only read on this Mac</span>}
            </p>
            {item.replacedBy && (
              <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
                <p className="min-w-0 text-[13px] leading-5 text-ink-400">{newer ? `Now: “${newer.text}”` : 'A newer fact took its place'}</p>
                <Button className="min-h-11" busy={busy} disabled={!live} aria-label={`Use again: ${item.text}`} onClick={() => void restore()}>Use again</Button>
              </div>
            )}
            {item.origin === 'outside' && !item.replacedBy && (
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                <span className="text-[13px] leading-5 text-ink-300">Tic ignores it until you keep it.</span>
                <Button tone="good" filled className="min-h-11" busy={busy} disabled={!live} aria-label={`Keep: ${item.text}`} onClick={() => void keep()}>Keep</Button>
              </div>
            )}
            {item.origin === 'tic' && !item.replacedBy && (
              <div className="mt-2 flex flex-wrap items-center justify-end gap-2">
                <Button className="min-h-11" busy={busy} disabled={!live} aria-label={`Keep: ${item.text}`} onClick={() => void keep()}>Keep</Button>
              </div>
            )}
          </div>
          {!item.replacedBy && <IconButton icon={Pencil} label={`Change: ${item.text}`} tip="Change" tone="change" className="!h-11 !w-11 shrink-0" disabled={!live || busy} onClick={() => { setWords(item.text); setEditing(true); }} />}
          <IconButton icon={Trash2} label={`Forget: ${item.text}`} tip="Forget" tone="stop" className="!h-11 !w-11 shrink-0" disabled={!live || busy} onClick={() => setForgetting(true)} />
        </div>
      )}
      {forgetting && !editing && (
        <div className="mt-3 flex flex-wrap items-center justify-end gap-2 border-t border-ink-700 pt-3">
          <span className="mr-auto text-[15px] text-ink-200">Forget this?</span>
          <Button className="min-h-11" onClick={() => setForgetting(false)} disabled={busy}>Keep it</Button>
          <Button tone="stop" filled className="min-h-11" busy={busy} onClick={() => void forget()}>Forget</Button>
        </div>
      )}
      {problem && <p role="alert" className="mt-2 text-[13px] text-danger">{problem}</p>}
    </li>
  );
}
