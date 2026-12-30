'use client';

import { useState } from 'react';
import { Button } from '@/components/ui';
import { field } from '@/components/ui/Field';
import { localZone, MAX_AGREEMENT_DAYS } from '@/lib/tic/agents/agreementEnd';
import { agreeWords, checkAgreementForm, defaultUntil, addressesOf, NO_SENDING_WORDS } from '@/lib/tic/agents/agreementForm';

/** The words the form puts in the message box, or '' while no address is given. Only the person sending them asks Tic. */
export function agreeRequest(name: string, addresses: string, daily: number, until: string): string {
  const people = addressesOf(addresses);
  return people.length ? agreeWords(name, people, daily, until) : '';
}

/**
 * Opens a small form for who the agent may email. It checks each line as the person types, and filling it in only puts
 * the request in the message box. The engine checks the same limits again when the request is made.
 */
export function ChooseRecipients({ agentName, live, dailyMax, onWrite }: { agentName: string; live: boolean; dailyMax: number; onWrite: (text: string) => void }) {
  const [open, setOpen] = useState(false);
  const [addresses, setAddresses] = useState('');
  const [daily, setDaily] = useState(1);
  const [until, setUntil] = useState('');
  // The clock is read once when the panel mounts; the default end date is 30 days after it until the person picks another.
  const [opened] = useState(() => Date.now());
  const zone = localZone();
  const shownUntil = until || defaultUntil(opened, zone);
  const openForm = () => { setDaily(1); setOpen(true); };
  const check = checkAgreementForm({ name: agentName, addresses, daily, until: shownUntil, now: opened, zone, dailyMax });
  if (!open) {
    const blocked = dailyMax < 1;
    return (
      <div className="space-y-2">
        <Button filled tone="go" className="min-h-11" disabled={!live || blocked} title={blocked ? NO_SENDING_WORDS : 'Opens a form for the people it may email. Nothing is agreed until you send it in chat.'} onClick={openForm}>
          Choose who it may email
        </Button>
        {blocked && <p className="text-[13px] leading-5 text-ink-300">{NO_SENDING_WORDS}</p>}
      </div>
    );
  }
  return (
    <form className="space-y-3 rounded-xl border border-ink-600 p-3" onSubmit={(event) => { event.preventDefault(); if (check.text) onWrite(check.text); setOpen(false); }}>
      <label className="block space-y-1 text-[13px] text-ink-300">
        <span>Email addresses</span>
        <textarea name="addresses" rows={2} value={addresses} onChange={(event) => setAddresses(event.target.value)} placeholder="priya@example.com, ops@example.com" aria-invalid={check.problems.some((line) => line.includes('not an email'))} className={`${field} py-2`} />
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block space-y-1 text-[13px] text-ink-300">
          <span>Most emails a day</span>
          <input type="number" min={1} max={Math.max(1, dailyMax)} name="daily" value={daily} onChange={(event) => setDaily(Number(event.target.value))} className={field} />
        </label>
        <label className="block space-y-1 text-[13px] text-ink-300">
          <span>Last day it may email</span>
          <input type="date" name="until" min={check.earliest} max={check.latest} value={shownUntil} onChange={(event) => setUntil(event.target.value)} className={field} />
        </label>
      </div>
      {check.problems.length > 0 && (
        <ul role="status" aria-live="polite" className="space-y-1 text-[13px] text-warn">
          {check.problems.map((line) => <li key={line}>{line}</li>)}
        </ul>
      )}
      <p className="text-[12px] text-ink-300">The longest agreement is {MAX_AGREEMENT_DAYS} days.</p>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" filled tone="go" className="min-h-11" disabled={check.problems.length > 0}>Put it in the message box</Button>
        <Button type="button" filled className="min-h-11" onClick={() => setOpen(false)}>Cancel</Button>
      </div>
    </form>
  );
}
