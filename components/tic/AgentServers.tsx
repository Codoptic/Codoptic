'use client';

import { useState } from 'react';
import { Button } from '@/components/ui';
import type { ConnectionView } from '@/lib/tic/connectors/connections';
import { serversChanged } from '@/lib/tic/agents/agreementForm';
import type { Act } from './shared';

/** The servers and plugins the agent may use, chosen by name. Each keeps its own approval rule for every call. */
export function AgentServers({ ticId, current, connections, live, act }: { ticId: string; current: string[]; connections: ConnectionView[]; live: boolean; act: Act }) {
  const [saved, setSaved] = useState<string[]>(current);
  const [picked, setPicked] = useState<string[]>(current);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const changed = serversChanged(saved, picked);
  const toggle = (name: string) => setPicked((now) => (now.includes(name) ? now.filter((item) => item !== name) : [...now, name]));
  const save = async () => {
    setSaving(true);
    const reply = await act({ do: 'agent.servers', tic: ticId, servers: picked });
    if (reply.ok) setSaved(picked);
    setMessage(reply.ok ? 'Saved. Any agreement for this agent asks again.' : (reply as { error?: string }).error ?? 'Not saved.');
    setSaving(false);
  };
  return (
    <section aria-labelledby="agent-servers" className="space-y-2 pb-2">
      <h4 id="agent-servers" className="text-[13px] font-semibold uppercase tracking-wide text-ink-300">Servers and plugins it may use</h4>
      {connections.length === 0 ? (
        <p className="text-[14px] leading-6 text-ink-300">None on your list yet. Connect one under Connections below.</p>
      ) : (
        <fieldset className="space-y-2">
          <legend className="sr-only">Choose the servers this agent may use</legend>
          {connections.map((item) => (
            <label key={item.name} className="flex min-h-11 items-center gap-3 text-[14px] text-ink-200">
              <input type="checkbox" className="h-5 w-5" checked={picked.includes(item.name)} disabled={!live} onChange={() => toggle(item.name)} />
              <span>{item.name}</span>
            </label>
          ))}
        </fieldset>
      )}
      {connections.length > 0 && (
        <div className="flex flex-wrap items-center gap-3">
          {changed && <Button filled className="min-h-11" disabled={!live || saving} onClick={() => void save()}>Save servers</Button>}
          {message && <p role="status" className="text-[13px] text-ink-300">{message}</p>}
        </div>
      )}
    </section>
  );
}
