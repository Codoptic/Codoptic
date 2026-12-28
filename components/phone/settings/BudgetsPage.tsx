'use client';

import { useCallback, useEffect, useState } from 'react';
import { AgentMark } from '@/components/agents/AgentMark';
import { Button, Field, field, Switch } from '@/components/ui';
import { agentName, asOutsideAgent, type OutsideAgentId } from '@/lib/agents/outside/types';
import { formatTokens, parseTokens } from '@/lib/analytics/format';
import { estimateWords } from '@/components/analytics/figures';
import { STANDARD_LIMITS, type BudgetSettings, type BudgetUse, type TokenLimits } from '@/lib/analytics/types';
import { confirmWithPasskey } from '../connection';
import { PageState, Said, type Loaded } from './settingsApi';
import type { PageProps } from './SettingsScreen';

/** Token limits, as the Mac keeps them. The phone changes the standard limits; limits for one model or agent are kept as they are. */
interface BudgetView { settings: BudgetSettings; uses: BudgetUse[] }
type Span = 'day' | 'week' | 'month';
const SPANS: Array<{ id: Span; label: string }> = [{ id: 'day', label: 'Per day' }, { id: 'week', label: 'Per week' }, { id: 'month', label: 'Per month' }];
/** The passkey request that confirms a change to the limits. */
const REQUEST = 'budget-limits';
const ENDPOINT = '/api/phone/analytics/budgets';

export function BudgetsPage({ live, onSaid }: PageProps) {
  const [loaded, setLoaded] = useState<Loaded<BudgetView>>({ state: 'loading' });
  const load = useCallback(async () => {
    try {
      const answer = await fetch(ENDPOINT, { cache: 'no-store' });
      if (answer.status === 401) return location.reload();
      const value = (await answer.json().catch(() => null)) as (BudgetView & { error?: { message?: string } }) | null;
      setLoaded(answer.ok && value?.settings ? { state: 'ready', value: { settings: value.settings, uses: value.uses ?? [] } } : { state: 'failed', said: value?.error?.message ?? 'Your Mac did not answer.' });
    } catch {
      setLoaded({ state: 'failed', said: 'No answer from your Mac. Check the connection and try again.' });
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const reload = useCallback(() => { setLoaded({ state: 'loading' }); void load(); }, [load]);
  return (
    <PageState loaded={loaded} reload={reload}>
      {(view) => <BudgetsForm view={view} live={live} onSaid={onSaid} onSaved={(next) => setLoaded({ state: 'ready', value: next })} />}
    </PageState>
  );
}

function BudgetsForm({ view, live, onSaid, onSaved }: { view: BudgetView; live: boolean; onSaid: PageProps['onSaid']; onSaved: (next: BudgetView) => void }) {
  // Nothing set yet shows the person's own defaults: 5B a day, 10B a week, 100B a month.
  const start = Object.values(view.settings.standard).some(Boolean) ? textOf(view.settings.standard) : textOf(STANDARD_LIMITS);
  const [on, setOn] = useState(view.settings.on);
  const [text, setText] = useState<Record<Span, string>>(start);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);

  const dirty = on !== view.settings.on || SPANS.some(({ id }) => text[id] !== start[id]);

  const save = async () => {
    const standard: TokenLimits = {};
    for (const { id } of SPANS) {
      const typed = text[id].trim();
      if (!typed) continue;
      const value = parseTokens(typed);
      if (value === null) return setSaid(`Use a number of tokens for ${id === 'day' ? 'a day' : id === 'week' ? 'a week' : 'a month'}, such as 5B, 250M or 12K.`);
      standard[id] = value;
    }
    const next: BudgetSettings = { ...view.settings, on, standard };
    setBusy(true);
    setSaid(null);
    // Changing a limit changes what runs may use: the passkey confirms it first, and the request carries that confirmation.
    const refused = await confirmWithPasskey(REQUEST);
    if (refused) {
      setBusy(false);
      return setSaid(refused);
    }
    try {
      const answer = await fetch(ENDPOINT, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ settings: next, toolCallId: REQUEST }) });
      const value = (await answer.json().catch(() => null)) as (Partial<BudgetView> & { error?: { message?: string } }) | null;
      if (answer.ok && value?.settings) {
        onSaved({ settings: value.settings, uses: value.uses ?? view.uses });
        onSaid({ ok: true, said: on ? 'Limits saved.' : 'Limits are off.' });
      } else {
        setSaid(`Not saved. ${value?.error?.message ?? 'Your Mac did not answer.'}`);
      }
    } catch {
      setSaid('Not saved. No answer from your Mac, so check before you change it again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-7">
      <Switch label="Limit tokens" hint={on ? 'On. A run stops when a limit is used up.' : 'Off. Nothing is limited. The default.'} checked={on} disabled={!live || busy} onChange={setOn} />
      {on && (
        <section aria-labelledby="standard-limits" className="space-y-3">
          <h2 id="standard-limits" className="text-[15px] font-medium text-ink-100">Limits for every model</h2>
          <p className="text-[13px] leading-5 text-ink-400">Tokens are input and output together. Write 5B, 250M or 12K.</p>
          {SPANS.map(({ id, label }) => (
            <Field key={id} label={label}>
              <input className={`${field} min-h-11 tabular-nums`} inputMode="text" placeholder="No limit" value={text[id]} disabled={!live || busy} onChange={(event) => setText((now) => ({ ...now, [id]: event.target.value }))} />
            </Field>
          ))}
          <button type="button" onClick={() => setText(textOf(STANDARD_LIMITS))} disabled={!live || busy} className="min-h-11 text-left text-sm font-medium text-accent disabled:opacity-50">Use the defaults: 5B a day, 10B a week, 100B a month</button>
        </section>
      )}
      <Button className="min-h-11" disabled={!live || busy || !dirty} busy={busy} onClick={() => void save()}>Save limits</Button>
      <p className="text-[13px] leading-5 text-ink-400">Saving asks for your passkey.</p>
      <Said text={said} />

      {view.uses.length > 0 && (
        <section aria-labelledby="used-so-far" className="space-y-4">
          <h2 id="used-so-far" className="text-[15px] font-medium text-ink-100">Used so far</h2>
          {view.uses.map((use) => <UseMeter key={`${use.about}:${use.of}:${use.span}`} use={use} />)}
        </section>
      )}
    </div>
  );
}

function UseMeter({ use }: { use: BudgetUse }) {
  const percent = use.limit > 0 ? Math.min(100, Math.round((use.used / use.limit) * 100)) : 0;
  const bar = percent >= 90 ? 'bg-danger' : percent >= 75 ? 'bg-warn' : 'bg-accent';
  const name = use.about === 'agent' && isAgent(use.of) ? agentName(use.of) : use.of;
  const spanName = use.span === 'day' ? 'today' : use.span === 'week' ? 'this week' : 'this month';
  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="flex min-w-0 items-center gap-2 text-ink-100">{use.about === 'agent' && isAgent(use.of) && <AgentMark agent={use.of} size={16} />}<span className="truncate">{name}, {spanName}</span></span>
        <span className="shrink-0 tabular-nums text-ink-300">{formatTokens(use.used)} of {formatTokens(use.limit)}{estimateWords(use.used, use.estimated) ? `, ${estimateWords(use.used, use.estimated)}` : ''}</span>
      </div>
      <div role="meter" aria-label={`${name}, ${spanName}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="h-2 w-full overflow-hidden rounded-full bg-ink-800">
        <div className={`h-full rounded-full ${bar}`} style={{ width: `${percent}%` }} />
      </div>
      <p className="text-[13px] leading-5 text-ink-400">Starts again {new Date(use.resetsAt).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</p>
    </div>
  );
}

const isAgent = (of: string): of is OutsideAgentId => Boolean(asOutsideAgent(of));
const textOf = (limits: TokenLimits): Record<Span, string> => ({ day: limits.day ? formatTokens(limits.day) : '', week: limits.week ? formatTokens(limits.week) : '', month: limits.month ? formatTokens(limits.month) : '' });
