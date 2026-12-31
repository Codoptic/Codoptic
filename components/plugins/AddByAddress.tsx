'use client';

import { useState } from 'react';
import { Button, Dialog, ErrorLine } from '@/components/ui';
import { field } from '@/components/ui/Field';
import { PLUGIN_KEY_MAX, PLUGIN_NAME_MAX, PLUGIN_WHERE_MAX } from '@/lib/plugins/actionSchema';
import type { PluginAction, PluginAnswer } from '@/lib/plugins/types';

type Run = (key: string, action: PluginAction) => Promise<PluginAnswer | null>;

/** A web address goes in as an address; anything else is taken as a command on this Mac. */
export function addAction(name: string, where: string, key: string): PluginAction {
  const text = where.trim();
  const isAddress = /^https?:\/\//i.test(text);
  return { do: 'add', name: name.trim(), ...(isAddress ? { url: text } : { command: text }), ...(key.trim() ? { key: key.trim() } : {}) };
}

/** An app that is not in the list. Codoptic has not checked it, and it says so before the person adds it. */
export function AddByAddress({ run, onClose, onAdded, initialName = '' }: { run: Run; onClose: () => void; onAdded: (line: string) => void; initialName?: string }) {
  const [name, setName] = useState(initialName);
  const [where, setWhere] = useState('');
  const [key, setKey] = useState('');
  const [error, setError] = useState<string | null>(null);
  const ready = name.trim() !== '' && where.trim() !== '';

  const add = async () => {
    setError(null);
    const answer = await run(`add:${name.trim()}`, addAction(name, where, key));
    if (!answer) return;
    if (answer.ok) onAdded(`${name.trim()} is added.`);
    else setError(answer.says);
  };

  return (
    <Dialog
      title="Add by address or command"
      onClose={onClose}
      width={520}
      actions={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button filled tone="go" disabled={!ready} onClick={add}>
            Add
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <p role="note" className="rounded-md border border-warn/40 bg-warn/10 p-3 text-[13px] leading-5 text-ink-100">
          Codoptic has not checked this address or command. Only add one you trust.
        </p>
        <label className="flex flex-col gap-1.5 text-[13px] font-medium text-ink-300">
          Name
          <input value={name} maxLength={PLUGIN_NAME_MAX} onChange={(event) => setName(event.target.value)} className={field} data-autofocus={initialName === '' ? true : undefined} />
        </label>
        <label className="flex flex-col gap-1.5 text-[13px] font-medium text-ink-300">
          Address or command
          <input value={where} maxLength={PLUGIN_WHERE_MAX} onChange={(event) => setWhere(event.target.value)} placeholder="https://… or a command" spellCheck={false} className={`${field} font-mono`} />
        </label>
        <label className="flex flex-col gap-1.5 text-[13px] font-medium text-ink-300">
          Key, if it needs one
          <input type="password" autoComplete="off" spellCheck={false} maxLength={PLUGIN_KEY_MAX} value={key} onChange={(event) => setKey(event.target.value)} className={field} />
        </label>
        <p className="text-[13px] text-ink-400">A key is kept in your Mac&apos;s keychain.</p>
        <ErrorLine message={error} />
      </div>
    </Dialog>
  );
}
