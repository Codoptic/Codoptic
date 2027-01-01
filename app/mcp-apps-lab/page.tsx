'use client';

import { useState } from 'react';
import { AppCard } from '@/components/chat/AppCard';
import { stopAllLive } from '@/lib/mcpApps/liveCards';

/**
 * Dev lab for app cards. Shows the card path with the lab servers: each button runs a lab tool, and a card is shown for the
 * view it declares. Needs CODOPTIC_MCP_APPS_LAB=1 on the dev server; otherwise the page says the lab is off.
 */
type Shown = { key: number; server: string; tool: string; uri: string; text: string; keep?: { key?: string; htmlHash?: string; resultId?: string } };

const RUNS: Array<{ label: string; server: string; tool: string }> = [
  { label: 'Chart card', server: 'lab-chart', tool: 'show_chart' },
  { label: 'Form card', server: 'lab-chart', tool: 'show_form' },
  { label: 'Hostile card', server: 'lab-hostile', tool: 'show_hostile' },
  { label: 'Huge view', server: 'lab-hostile', tool: 'show_huge' },
  { label: 'Plain-type view', server: 'lab-hostile', tool: 'show_plain' },
  { label: 'Password view', server: 'lab-hostile', tool: 'show_password' },
];

export default function McpAppsLabPage() {
  const [labOn, setLabOn] = useState<boolean | null>(null);
  const [cards, setCards] = useState<Shown[]>([]);
  const [draft, setDraft] = useState('');
  const [status, setStatus] = useState('');

  async function post(body: unknown) {
    const res = await fetch('/api/mcp-apps/lab', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, json: (await res.json().catch(() => null)) as Record<string, unknown> | null };
  }

  async function start() {
    const { status: code, json } = await post({ op: 'start' });
    setLabOn(code !== 404);
    setStatus(code === 200 ? `Started: ${(json?.servers as string[] | undefined)?.join(', ')}` : 'The lab is off (set CODOPTIC_MCP_APPS_LAB=1).');
  }

  async function run(server: string, tool: string, label: string) {
    const { json } = await post({ op: 'run', server, tool, args: {} });
    if (!json || typeof json.card !== 'string') {
      setStatus(`${label}: no view (${String(json?.text ?? json?.error ?? 'nothing returned').slice(0, 120)})`);
      return;
    }
    setCards((items) => [...items, { key: items.length + 1 + Date.now(), server, tool, uri: json.card as string, text: String(json.text ?? ''), keep: json.keep as Shown['keep'] }]);
  }

  return (
    <main className="mx-auto max-w-2xl p-4 font-sans text-[14px] text-ink-200">
      <h1 className="text-lg font-semibold">App cards lab</h1>
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" onClick={start} className="ui-target rounded border border-ink-600 px-2 hover:bg-ink-850">Start labs</button>
        {RUNS.map((r) => (
          <button key={r.label} type="button" onClick={() => run(r.server, r.tool, r.label)} className="ui-target rounded border border-ink-600 px-2 hover:bg-ink-850">
            {r.label}
          </button>
        ))}
        <button type="button" onClick={() => stopAllLive()} className="ui-target rounded border border-ink-600 px-2 hover:bg-ink-850">Stop</button>
      </div>
      <p role="status" className="mt-2 text-ink-400" data-lab={labOn === null ? 'unknown' : labOn ? 'on' : 'off'}>{status}</p>
      <label className="mt-3 block text-ink-400">
        Message box
        <textarea aria-label="Message box" value={draft} onChange={(e) => setDraft(e.target.value)} rows={3} className="mt-1 w-full rounded border border-ink-700 bg-ink-900 p-2" />
      </label>
      <div className="mt-3 space-y-3">
        {cards.map((c) => (
          <AppCard key={c.key} server={c.server} tool={c.tool} uri={c.uri} text={c.text} keep={c.keep} onDraft={setDraft} />
        ))}
      </div>
    </main>
  );
}
