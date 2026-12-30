'use client';

import { useState } from 'react';
import { Button } from '@/components/ui';
import { field } from '@/components/ui/Field';

/** The words the form puts in the message box. Only the person sending them asks Tic; the form agrees to nothing. */
export function agreeRequest(name: string, addresses: string, daily: number, until: string): string {
  const people = addresses.split(/[\s,;]+/).map((item) => item.trim()).filter(Boolean);
  if (!people.length) return '';
  return `Agree that ${name} may email ${people.join(', ')}, up to ${daily} a day, until ${until}.`;
}

/** Opens a small form for who the agent may email. Filling it in only puts the request in the message box. */
export function ChooseRecipients({ agentName, live, onWrite }: { agentName: string; live: boolean; onWrite: (text: string) => void }) {
  const [open, setOpen] = useState(false);
  const [addresses, setAddresses] = useState('');
  const [daily, setDaily] = useState(1);
  const [until, setUntil] = useState('');
  const text = agreeRequest(agentName, addresses, daily, until);
  if (!open) {
    return <Button filled tone="go" className="min-h-11" disabled={!live} title="Opens a form for the people it may email. Nothing is agreed until you send it in chat." onClick={() => setOpen(true)}>Choose who it may email</Button>;
  }
  return (
    <form className="space-y-3 rounded-xl border border-ink-600 p-3" onSubmit={(event) => { event.preventDefault(); if (text) onWrite(text); setOpen(false); }}>
      <label className="block space-y-1 text-[13px] text-ink-300">
        <span>Email addresses</span>
        <textarea name="addresses" rows={2} value={addresses} onChange={(event) => setAddresses(event.target.value)} placeholder="priya@example.com, ops@example.com" className={`${field} py-2`} />
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block space-y-1 text-[13px] text-ink-300">
          <span>Times a day, most</span>
          <input type="number" min={1} max={10} name="daily" value={daily} onChange={(event) => setDaily(Math.max(1, Math.min(10, Number(event.target.value) || 1)))} className={field} />
        </label>
        <label className="block space-y-1 text-[13px] text-ink-300">
          <span>Last day it may email</span>
          <input type="date" name="until" value={until} onChange={(event) => setUntil(event.target.value)} className={field} />
        </label>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" filled tone="go" className="min-h-11" disabled={!text || !until}>Put it in the message box</Button>
        <Button type="button" filled className="min-h-11" onClick={() => setOpen(false)}>Cancel</Button>
      </div>
    </form>
  );
}
