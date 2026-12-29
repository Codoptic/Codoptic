'use client';

import { agentName, OUTSIDE_AGENTS, type AgentId } from '@/lib/agents/outside/types';
import { useEffect, useState } from 'react';
import { CircleAlert, Check, History, Plus, Save, Trash2 } from 'lucide-react';
import { Button, Field, IconButton, Switch, field } from '@/components/ui';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { formatTokens, parseTokens } from '@/lib/analytics/format';
import { estimateWords } from '@/components/analytics/figures';
import { STANDARD_LIMITS, type BudgetSettings, type BudgetUse, type TokenLimits } from '@/lib/analytics/types';

type Span = 'day' | 'week' | 'month';
const SPANS: Span[] = ['day', 'week', 'month'];
const SPAN_NAME: Record<Span, string> = { day: 'Day', week: 'Week', month: 'Month' };
/** Those that report what they use on the Mac, and those a limit is set for. */
const AGENT_IDS: AgentId[] = ['codoptic', ...OUTSIDE_AGENTS];
/** Providers billed by the token with an API key. Plans and local models never get a price. */
const PAID_PROVIDERS = ['openai', 'anthropic', 'gemini', 'foundry', 'grok', 'mistral', 'deepseek', 'openrouter'] as const;

interface View {
  settings: BudgetSettings;
  prices: Record<string, { input: number; output: number }>;
  uses: BudgetUse[];
}

type Target = { about: 'standard' } | { about: 'model'; of: string } | { about: 'agent'; of: string };

async function request<T>(url: string, init?: RequestInit): Promise<{ ok: true; value: T } | { ok: false; error: string }> {
  try {
    const response = await fetch(url, { ...init, headers: { 'Content-Type': 'application/json' } });
    const body = (await response.json().catch(() => null)) as { error?: { message?: string } | string } | null;
    if (response.ok) return { ok: true, value: body as T };
    const error = typeof body?.error === 'string' ? body.error : body?.error?.message;
    return { ok: false, error: error ?? 'Codoptic did not answer. Try again.' };
  } catch {
    return { ok: false, error: 'Codoptic could not be reached. Check that it is running.' };
  }
}

/** A token figure typed as "5B", "250M" or "12K". A bad entry is marked, and the saved figure stays as it was. */
function TokenField({ label, value, onChange }: { label: string; value: number | undefined; onChange: (next: number | undefined) => void }) {
  const [text, setText] = useState(value ? formatTokens(value) : '');
  const [bad, setBad] = useState(false);
  useEffect(() => {
    setText(value ? formatTokens(value) : '');
    setBad(false);
  }, [value]);
  return (
    <Field label={label}>
      <input
        className={`${field} tabular-nums`}
        inputMode="text"
        placeholder="No limit"
        value={text}
        aria-invalid={bad || undefined}
        onChange={(event) => {
          const typed = event.target.value;
          setText(typed);
          if (!typed.trim()) {
            setBad(false);
            onChange(undefined);
            return;
          }
          const parsed = parseTokens(typed);
          setBad(parsed === null);
          if (parsed !== null) onChange(parsed);
        }}
      />
    </Field>
  );
}

/** One bar and one word for it: the words say how far it is, and the colour only repeats them. */
function UseLine({ use }: { use: BudgetUse | undefined }) {
  if (!use) return <p className="text-[13px] text-ink-400">Nothing used yet.</p>;
  const ratio = use.used / use.limit;
  const percent = Math.round(ratio * 100);
  const word = ratio >= 1 ? 'Used up' : ratio >= 0.8 ? `Nearly used up, ${percent}%` : `${percent}% used`;
  const Icon = ratio >= 0.8 ? CircleAlert : Check;
  const barClass = ratio >= 1 ? 'bg-danger' : ratio >= 0.8 ? 'bg-warn' : 'bg-accent-cool';
  const textClass = ratio >= 1 ? 'text-danger' : ratio >= 0.8 ? 'text-warn' : 'text-accent-cool';
  return (
    <div className="space-y-1">
      <div className="h-2 overflow-hidden rounded-full bg-ink-800" role="presentation">
        <div className={`h-full rounded-full ${barClass}`} style={{ width: `${Math.min(100, percent)}%` }} />
      </div>
      <p className={`flex items-center gap-1.5 text-[13px] ${textClass}`}>
        <Icon size={14} aria-hidden />
        <span>{word}</span>
        <span className="text-ink-400">({formatTokens(use.used)} of {formatTokens(use.limit)}{estimateWords(use.used, use.estimated) ? `, ${estimateWords(use.used, use.estimated)}` : ''})</span>
      </p>
    </div>
  );
}

/** Budgets for tokens. Off by default. The standard limits apply to every model that has none of its own. */
export function BudgetSettings() {
  const [view, setView] = useState<View | null>(null);
  const [draft, setDraft] = useState<BudgetSettings | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  /** The part of the page the last word belongs to, so it is said beside the button that was pressed. */
  const [about, setAbout] = useState<'limits' | 'prices' | 'forget'>('limits');
  const [newModel, setNewModel] = useState('');
  const [newAgent, setNewAgent] = useState('codoptic');
  const [forgetDay, setForgetDay] = useState('');
  const [confirmForget, setConfirmForget] = useState(false);
  const [priceProvider, setPriceProvider] = useState<(typeof PAID_PROVIDERS)[number]>('anthropic');
  const [priceModel, setPriceModel] = useState('');
  const [priceIn, setPriceIn] = useState('');
  const [priceOut, setPriceOut] = useState('');

  const accept = (next: View) => {
    setView(next);
    setDraft(structuredClone(next.settings));
  };

  useEffect(() => {
    let live = true;
    request<View>('/api/analytics/budgets').then((result) => {
      if (!live) return;
      if (result.ok) accept(result.value);
      else setProblem(result.error);
    });
    return () => {
      live = false;
    };
  }, []);

  const spentFor = (target: Target, span: Span): BudgetUse | undefined =>
    view?.uses.find((use) => use.span === span && (target.about === 'standard' ? false : use.about === target.about && use.of === target.of));

  const limitsOf = (target: Target): TokenLimits | undefined => {
    if (!draft) return undefined;
    if (target.about === 'standard') return draft.standard;
    return target.about === 'model' ? draft.models[target.of] : draft.agents[target.of as keyof BudgetSettings['agents']];
  };

  const setLimit = (target: Target, span: Span, amount: number | undefined) => {
    setSaved(null);
    setDraft((current) => {
      if (!current) return current;
      const next = structuredClone(current);
      if (target.about === 'standard') next.standard = { ...next.standard, [span]: amount };
      else if (target.about === 'model') next.models[target.of] = { ...next.models[target.of], [span]: amount };
      else next.agents[target.of as keyof BudgetSettings['agents']] = { ...next.agents[target.of as keyof BudgetSettings['agents']], [span]: amount };
      return next;
    });
  };

  const setOn = (on: boolean) => {
    setSaved(null);
    setDraft((current) => {
      if (!current) return current;
      const standardEmpty = !Object.keys(current.standard).length;
      return { ...current, on, standard: on && standardEmpty ? { ...STANDARD_LIMITS } : current.standard };
    });
  };

  const addRow = (target: { about: 'model'; of: string } | { about: 'agent'; of: string }) => {
    setSaved(null);
    setDraft((current) => {
      if (!current) return current;
      const next = structuredClone(current);
      if (target.about === 'model') next.models[target.of] = { ...STANDARD_LIMITS };
      else next.agents[target.of as keyof BudgetSettings['agents']] = { ...STANDARD_LIMITS };
      return next;
    });
  };

  const removeRow = (target: { about: 'model'; of: string } | { about: 'agent'; of: string }) => {
    setSaved(null);
    setDraft((current) => {
      if (!current) return current;
      const next = structuredClone(current);
      if (target.about === 'model') delete next.models[target.of];
      else delete next.agents[target.of as keyof BudgetSettings['agents']];
      return next;
    });
  };

  const save = async () => {
    if (!draft) return;
    setAbout('limits');
    setProblem(null);
    const result = await request<View>('/api/analytics/budgets', { method: 'POST', body: JSON.stringify({ settings: draft }) });
    if (result.ok) {
      accept(result.value);
      setSaved('Saved.');
    } else setProblem(result.error);
  };

  /** A price is sent with its own values, not read from the form, so a remove button can send one for any row. */
  const sendPrice = async (price: { provider: string; model: string; input?: number; output?: number }) => {
    const body = price.input === undefined || price.output === undefined
      ? { price: { provider: price.provider, model: price.model, clear: true } }
      : { price: { provider: price.provider, model: price.model, input: price.input, output: price.output } };
    setAbout('prices');
    setProblem(null);
    const result = await request<View>('/api/analytics/budgets', { method: 'POST', body: JSON.stringify(body) });
    if (result.ok) {
      // Limits being changed above stay as they are.
      setView(result.value);
      setSaved(price.input === undefined ? 'Price removed.' : 'Price saved.');
    } else setProblem(result.error);
  };

  const savePrice = async () => {
    const model = priceModel.trim();
    if (!model) return setProblem('Name the model the price is for.');
    const input = Number(priceIn);
    const output = Number(priceOut);
    if (priceIn.trim() === '' || priceOut.trim() === '' || !Number.isFinite(input) || !Number.isFinite(output) || input < 0 || output < 0) {
      return setProblem('Enter both prices in dollars per million tokens.');
    }
    await sendPrice({ provider: priceProvider, model, input, output });
  };

  const forget = async () => {
    setConfirmForget(false);
    setAbout('forget');
    setProblem(null);
    const result = await request<{ removed: number }>('/api/analytics/usage/forget', { method: 'POST', body: JSON.stringify({ before: forgetDay }) });
    if (result.ok) setSaved(`Removed ${result.value.removed} records from before ${forgetDay}.`);
    else setProblem(result.error);
  };

  if (!view || !draft) {
    return <p className="text-sm text-ink-400">{problem ?? 'Loading the limits…'}</p>;
  }

  const modelRows = Object.keys(draft.models).sort();
  const agentRows = Object.keys(draft.agents).sort();
  const knownModels = [...new Set(view.uses.filter((use) => use.about === 'model').map((use) => use.of))].filter((model) => !(model in draft.models));
  const priceRows = Object.entries(view.prices).sort(([a], [b]) => a.localeCompare(b));

  const limitBlock = (target: Target, title: string, remove?: () => void) => (
    <fieldset className="space-y-3 border-t border-ink-700 pt-3" aria-label={title}>
      <div className="flex items-center justify-between gap-2">
        <legend className="text-sm font-medium text-ink-100">{title}</legend>
        {remove && <IconButton icon={Trash2} label={`Remove ${title}`} tip="Remove this limit" tone="stop" onClick={remove} />}
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        {SPANS.map((span) => (
          <div key={span} className="space-y-2">
            <TokenField label={`${SPAN_NAME[span]} limit`} value={limitsOf(target)?.[span]} onChange={(amount) => setLimit(target, span, amount)} />
            {draft.on && target.about !== 'standard' && limitsOf(target)?.[span] ? <UseLine use={spentFor(target, span)} /> : null}
          </div>
        ))}
      </div>
    </fieldset>
  );

  const said = (part: typeof about) => about !== part ? null : problem
    ? <p role="alert" className="text-[13px] text-danger">{problem}</p>
    : saved ? <p role="status" className="text-[13px] text-accent-cool">{saved}</p> : null;

  return (
    <div className="space-y-6">
      <section className="space-y-4" aria-label="Token limits">
        <Switch
          label="Limit tokens"
          hint="Off: nothing is held back. On: a run stops between two replies once a limit is reached, and waits until it starts again."
          checked={draft.on}
          onChange={setOn}
        />
        {draft.on && limitBlock({ about: 'standard' }, 'Every model')}
        {draft.on && modelRows.map((model) => limitBlock({ about: 'model', of: model }, model, () => removeRow({ about: 'model', of: model })))}
        {draft.on && agentRows.map((agent) => limitBlock({ about: 'agent', of: agent }, agentName(agent as AgentId), () => removeRow({ about: 'agent', of: agent })))}
        {draft.on && (
          <div className="flex flex-wrap items-end gap-2 border-t border-ink-700 pt-3">
            <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm text-ink-300">
              Model name
              <input className={field} list="budget-models" value={newModel} placeholder="e.g. claude-sonnet-5-6" onChange={(event) => setNewModel(event.target.value)} />
              <datalist id="budget-models">{knownModels.map((model) => <option key={model} value={model} />)}</datalist>
            </label>
            <IconButton
              icon={Plus}
              label="Add a model limit"
              tip="Add a limit for this model"
              tone="good"
              disabled={!newModel.trim()}
              onClick={() => {
                addRow({ about: 'model', of: newModel.trim() });
                setNewModel('');
              }}
            />
            <label className="flex flex-col gap-1 text-sm text-ink-300">
              Agent
              <select className={field} value={newAgent} onChange={(event) => setNewAgent(event.target.value)}>
                {AGENT_IDS.map((id) => [id, agentName(id)] as const).map(([id, name]) => (
                  <option key={id} value={id}>{name}</option>
                ))}
              </select>
            </label>
            <IconButton icon={Plus} label="Add an agent limit" tip="Add a limit for this agent" tone="good" onClick={() => addRow({ about: 'agent', of: newAgent })} />
          </div>
        )}
        {JSON.stringify(draft) !== JSON.stringify(view.settings) && <Button icon={Save} tone="good" filled onClick={() => void save()}>Save limits</Button>}
        {said('limits')}
      </section>

      <section className="space-y-3 border-t border-ink-700 pt-4" aria-label="Prices">
        <h3 className="text-sm font-medium text-ink-100">Prices for API-key models</h3>
        <p className="text-[13px] text-ink-400">Plans and local models never show money. Enter the price in dollars per million tokens for a model paid by its API key.</p>
        {priceRows.length > 0 && (
          <ul className="space-y-1 text-sm text-ink-300">
            {priceRows.map(([key, price]) => {
              const parts = key.split('/');
              const provider = parts[0] ?? '';
              const model = parts.slice(1).join('/');
              return (
                <li key={key} className="flex items-center justify-between gap-2">
                  <span>{model} <span className="text-ink-400">({provider})</span>: ${price.input} in, ${price.output} out per million tokens</span>
                  <IconButton icon={Trash2} label={`Remove the price for ${model}`} tip="Remove this price" tone="stop" onClick={() => void sendPrice({ provider, model })} />
                </li>
              );
            })}
          </ul>
        )}
        <div className="grid gap-2 sm:grid-cols-[1fr_1fr_120px_120px_auto] sm:items-end">
          <label className="flex flex-col gap-1 text-sm text-ink-300">
            Provider
            <select className={field} value={priceProvider} onChange={(event) => setPriceProvider(event.target.value as (typeof PAID_PROVIDERS)[number])}>
              {PAID_PROVIDERS.map((provider) => <option key={provider} value={provider}>{provider}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm text-ink-300">
            Model
            <input className={field} value={priceModel} onChange={(event) => setPriceModel(event.target.value)} placeholder="Model name" />
          </label>
          <label className="flex flex-col gap-1 text-sm text-ink-300">
            Input $
            <input className={`${field} tabular-nums`} inputMode="decimal" value={priceIn} onChange={(event) => setPriceIn(event.target.value)} placeholder="0.00" />
          </label>
          <label className="flex flex-col gap-1 text-sm text-ink-300">
            Output $
            <input className={`${field} tabular-nums`} inputMode="decimal" value={priceOut} onChange={(event) => setPriceOut(event.target.value)} placeholder="0.00" />
          </label>
          <IconButton icon={Save} label="Save price" tip="Save price" tone="good" onClick={() => void savePrice()} />
        </div>
        {said('prices')}
      </section>

      <section className="space-y-3 border-t border-ink-700 pt-4" aria-label="Forget usage">
        <h3 className="text-sm font-medium text-ink-100">Forget usage</h3>
        <p className="text-[13px] text-ink-400">Deletes the usage counts before a day. Usage from that day on stays.</p>
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1 text-sm text-ink-300">
            Before
            <input type="date" className={field} value={forgetDay} onChange={(event) => setForgetDay(event.target.value)} />
          </label>
          <Button icon={History} tone="stop" disabled={!forgetDay} onClick={() => setConfirmForget(true)}>Forget usage before…</Button>
        </div>
        {said('forget')}
      </section>

      <ConfirmDialog
        open={confirmForget}
        title="Forget usage?"
        message={`The usage counts before ${forgetDay} are deleted for good. This cannot be undone. Usage from ${forgetDay} on stays.`}
        confirmLabel="Forget"
        onConfirm={() => void forget()}
        onCancel={() => setConfirmForget(false)}
      />
    </div>
  );
}
