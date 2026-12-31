'use client';

import { Check, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { Button } from '@/components/ui';
import { COULD_NOT_SEND, OFFLINE } from '@/lib/needsYou/format';
import type { NeedItem } from '@/lib/needsYou/types';

/** How long the result stays on the card before the row leaves the list. */
const LEAVE_MS = 800;
const DELIVERY = [
  { choice: 'review', label: 'Open for review' },
  { choice: 'draft', label: 'Open as draft' },
  { choice: 'fix', label: 'Start a fix' },
] as const;

/** A short id for one press, so a press sent twice over a bad connection counts once on the Mac. */
const pressId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;

interface Note { text: string; tone: 'status' | 'alert'; again?: boolean }

/**
 * The answers a row of Needs you takes on the phone, in place: Approve once and Decline for a plain approval, See details and
 * Decline for a risky one, a question's options or typed answer, and a delivery's choices. Each one is checked on the Mac.
 * Renders nothing when the row has no answer to give here (it opens in full, as before).
 */
export function NeedAnswer({ item, onDetails, onLeave, onReload }: { item: NeedItem; onDetails: () => void; onLeave: (item: NeedItem, text: string) => void; onReload: () => void }) {
  const [sending, setSending] = useState(false);
  const [done, setDone] = useState(false);
  const [note, setNote] = useState<Note | null>(null);
  const [picks, setPicks] = useState<string[]>([]);
  const [own, setOwn] = useState('');
  const [opening, setOpening] = useState<'review' | 'draft' | null>(null);
  const again = useRef<(() => void) | null>(null);

  const decide = item.decide && item.decide.fingerprint ? { toolCallId: item.decide.toolCallId, fingerprint: item.decide.fingerprint } : null;
  const ask = item.ask;
  const delivery = item.answers;
  if (!decide && !ask && !delivery) return null;

  const send = async (path: string, body: Record<string, unknown>) => {
    again.current = () => void send(path, body);
    setSending(true);
    setNote(null);
    const res = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ requestId: pressId(), ...body }) }).catch(() => null);
    const data = res ? ((await res.json().catch(() => null)) as { ok?: boolean; code?: string; said?: string } | null) : null;
    setSending(false);
    const said = data?.said ?? '';
    if (res?.ok && data?.ok === true) {
      setDone(true);
      setNote({ text: said || 'Done.', tone: 'status' });
      window.setTimeout(() => onLeave(item, said || 'Done.'), LEAVE_MS);
      return;
    }
    // Answered on the Mac, or gone: the row leaves. A changed request stays, and the list reads again to show it as it now is.
    if (data?.code === 'answered' || data?.code === 'gone') {
      onLeave(item, said);
      onReload();
      return;
    }
    if (data?.code === 'changed' || data?.code === 'risky') {
      setNote({ text: said, tone: 'alert' });
      onReload();
      return;
    }
    setNote({ text: res ? (said || COULD_NOT_SEND) : OFFLINE, tone: 'alert', again: true });
  };

  const off = sending || done;
  const approve = () => decide && void send('/api/phone/needs/answer', { id: item.id, decision: 'approve', fingerprint: decide.fingerprint });
  const decline = () => decide && void send('/api/phone/needs/answer', { id: item.id, decision: 'decline', fingerprint: decide.fingerprint });
  const answer = (chosen: string[], typed: string) => ask && void send('/api/phone/needs/answer', { id: item.id, runId: ask.runId, questionId: ask.questionId, picks: chosen, ...(typed ? { text: typed } : {}) });
  const deliver = (choice: 'review' | 'draft' | 'fix') => delivery && void send('/api/phone/needs/delivery', { projectRoot: delivery.projectRoot, key: delivery.key, choice });
  const toggle = (label: string) => setPicks((current) => (current.includes(label) ? current.filter((value) => value !== label) : [...current, label]));

  return (
    <div className="space-y-2 pt-1">
      {decide && !item.risky && (
        <>
          <div className="flex gap-2">
            <Button icon={Check} tone="go" filled className="min-h-11 flex-1" busy={sending} disabled={off} aria-label={`Approve once: ${item.what}`} onClick={approve}>Approve once</Button>
            <Button icon={X} className="min-h-11 flex-1" disabled={off} aria-label={`Decline: ${item.what}`} onClick={decline}>Decline</Button>
          </div>
          <p className="text-[13px] leading-5 text-ink-400">Approve once runs this one step only. Nothing is kept for later.</p>
        </>
      )}
      {decide && item.risky && (
        <>
          <p className="text-[13px] leading-5 text-ink-400">This one is risky, so it opens in full. Approving happens there.</p>
          <div className="flex gap-2">
            <Button className="min-h-11 flex-1" disabled={off} aria-label={`See details: ${item.what}`} onClick={onDetails}>See details</Button>
            <Button icon={X} className="min-h-11 flex-1" busy={sending} disabled={off} aria-label={`Decline: ${item.what}`} onClick={decline}>Decline</Button>
          </div>
        </>
      )}
      {ask && (
        <div className="space-y-2">
          <p className="break-words text-[15px] leading-6 text-ink-100">{ask.question}</p>
          {ask.options.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {ask.options.map((label) => ask.several ? (
                <Button key={label} className="min-h-11" disabled={off} aria-pressed={picks.includes(label)} onClick={() => toggle(label)}>{label}</Button>
              ) : (
                <Button key={label} className="min-h-11" disabled={off} onClick={() => void answer([label], '')}>{label}</Button>
              ))}
            </div>
          )}
          {ask.several && picks.length > 0 && <Button tone="go" filled className="min-h-11" disabled={off} onClick={() => void answer(picks, '')}>Send {picks.length} picked</Button>}
          <form className="flex gap-2" onSubmit={(event) => { event.preventDefault(); if (own.trim()) void answer(picks, own.trim()); }}>
            <label className="sr-only" htmlFor={`own-${item.id}`}>Your own answer</label>
            <input id={`own-${item.id}`} value={own} onChange={(event) => setOwn(event.target.value)} maxLength={8000} disabled={off} placeholder="Or type your answer" className="min-h-11 min-w-0 flex-1 rounded-lg border border-ink-700 bg-ink-850 px-3 text-[15px] text-ink-100 placeholder:text-ink-500" />
            <Button type="submit" className="min-h-11" disabled={off || !own.trim()}>Send</Button>
          </form>
        </div>
      )}
      {delivery && !opening && (
        <div className="flex flex-wrap gap-2">
          {DELIVERY.filter((option) => delivery.choices.includes(option.choice)).map((option) => (
            <Button key={option.choice} tone="go" filled={option.choice !== 'draft'} className="min-h-11" busy={sending} disabled={off} onClick={() => (option.choice === 'fix' ? deliver('fix') : setOpening(option.choice))}>{option.label}</Button>
          ))}
        </div>
      )}
      {delivery && opening && (
        <>
          {/* Others can see a pull request, so it takes a second, plain yes. */}
          <p className="text-[15px] leading-6 text-ink-100">This sends the branch to GitHub and opens a pull request{opening === 'draft' ? ' as a draft' : ''}. Others with access to the repository can see it.</p>
          <div className="flex gap-2">
            <Button tone="go" filled className="min-h-11 flex-1" busy={sending} disabled={off} onClick={() => deliver(opening)}>{opening === 'draft' ? 'Open the draft' : 'Open it'}</Button>
            <Button className="min-h-11 flex-1" disabled={off} onClick={() => setOpening(null)}>Not now</Button>
          </div>
        </>
      )}
      {note && (
        <p role={note.tone === 'alert' ? 'alert' : 'status'} aria-live="polite" className={note.tone === 'alert' ? 'flex flex-wrap items-center gap-3 text-[13px] leading-5 text-danger' : 'rounded-lg bg-ink-800 px-3 py-2 text-[15px] leading-6 text-ink-100'}>
          {note.text}
          {note.again && <Button className="min-h-11" onClick={() => again.current?.()}>Try again</Button>}
        </p>
      )}
    </div>
  );
}
