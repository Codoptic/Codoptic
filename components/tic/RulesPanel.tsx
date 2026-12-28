'use client';

import { Plus, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Button, ErrorLine, IconButton } from '@/components/ui';
import { Field, field } from '@/components/ui/Field';
import type { StandingRule } from '@/lib/tic/policy';
import { POLICY_MAX, type PolicyRule, type RuleKind, type TicProfile } from '@/lib/tic/types';
import { EmptyNote, Heading, type Act } from './shared';

/** Plain words for each kind of action, in the order the choices are listed. */
const KIND_WORDS: Record<RuleKind, string> = {
  read: 'Looking things up',
  note: 'Notes and task lists',
  remember: 'Remembering things about you',
  routine: 'Setting up routines',
  change: 'Changing things on this Mac or in your accounts',
  reach: 'Opening web addresses',
  send: 'Sending messages to other people',
  share: 'Giving other people access',
  delete: 'Deleting things',
  buy: 'Spending money',
};

const EFFECT_WORDS: Record<PolicyRule['effect'], string> = {
  allow: 'Allow without asking',
  ask: 'Ask me first',
  never: 'Never',
};
/** The order the rules are listed in: allowed, asked about, then refused. */
const EFFECT_ORDER: PolicyRule['effect'][] = ['allow', 'ask', 'never'];
/** A purchase is asked about every time, so it is never offered as allowed. */
const effectsFor = (kind?: RuleKind) => (kind === 'buy' ? EFFECT_ORDER.filter((effect) => effect !== 'allow') : EFFECT_ORDER);

const toolWords = (name: string): string => name.replace(/_/g, ' ');

/** The rule, in words the person can read: what it covers and what Tic does. */
function scopeWords(scope: PolicyRule['scope']): string {
  return 'tool' in scope ? `The ${toolWords(scope.tool)} tool` : KIND_WORDS[scope.kind];
}

export interface RulesPanelProps {
  tic: TicProfile;
  /** The person's own rules. */
  policy: PolicyRule[];
  /** Approvals the person chose to remember: Tic does these again without asking. */
  remembered: StandingRule[];
  /** Tool names a rule can be written for. */
  toolNames: string[];
  live: boolean;
  act: Act;
}

type Row = { key: string; effect: PolicyRule['effect'] | 'remembered'; text: string; scope?: PolicyRule['scope']; remove: () => Promise<void> };

/** Tic's rules: what it may do without asking, what it must ask about, and what it never does. Only the person changes these. */
export function RulesPanel({ tic, policy, remembered, toolNames, live, act }: RulesPanelProps) {
  // A kind or a tool, picked from one list: "kind:send" or "tool:send_mail".
  const [choice, setChoice] = useState(`kind:${Object.keys(KIND_WORDS)[0]}`);
  const [effect, setEffect] = useState<PolicyRule['effect']>('ask');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState('');

  const run = async (action: Parameters<Act>[0], done: string) => {
    setBusy(true);
    setProblem(null);
    setSaved('');
    const reply = await act(action);
    setBusy(false);
    if (reply.ok) setSaved(done);
    else setProblem(reply.error);
  };

  const add = async (event: FormEvent) => {
    event.preventDefault();
    const [kind, value] = choice.split(/:(.*)/s) as [string, string];
    const scope = kind === 'tool' ? { tool: value } : { kind: value as RuleKind };
    await run({ do: 'policy.add', tic: tic.id, scope, effect: choice === 'kind:buy' && effect === 'allow' ? 'ask' : effect }, 'Rule saved.');
  };

  const rows: Row[] = [
    ...EFFECT_ORDER.flatMap((item) => policy.filter((rule) => rule.effect === item).map((rule): Row => ({
      key: rule.id,
      effect: rule.effect,
      text: scopeWords(rule.scope),
      scope: rule.scope,
      remove: () => run({ do: 'policy.remove', tic: tic.id, id: rule.id }, 'Rule removed.'),
    }))),
    ...remembered.map((rule): Row => ({
      key: `remembered:${rule.tool}\n${rule.target}`,
      effect: 'remembered',
      text: `${toolWords(rule.tool)}${rule.target ? `, for ${rule.target}` : ''}`,
      remove: () => run({ do: 'rule.remove', tic: tic.id, tool: rule.tool, target: rule.target }, 'Approval forgotten.'),
    })),
  ];
  const full = policy.length >= POLICY_MAX;

  return (
    <section className="space-y-3" aria-labelledby="rules-heading">
      <Heading id="rules-heading">Rules</Heading>
      <p className="text-[13px] leading-5 text-ink-400">
        Tell {tic.name} what it may do without asking, what to check first, and what it never does. Built-in limits always stay: Tic never moves money,
        trades, changes security settings or types a password, card or ID number. An allow rule does not apply once outside words or your private
        data are in the chat, never to something that must be approved each time, and never to a purchase.
      </p>

      {rows.length === 0 ? (
        <EmptyNote>No rules yet. Tic asks before anything that sends, spends, deletes or shares. Add a rule below to change that.</EmptyNote>
      ) : (
        <ul className="divide-y divide-ink-700 rounded-2xl border border-ink-700" aria-label="Rules and remembered approvals">
          {rows.map((row) => (
            <li key={row.key} className="flex items-center gap-2 py-1 pl-4 pr-1">
              <span className="min-w-0 flex-1 py-2">
                <span className="block break-words text-[15px] leading-6 text-ink-100">{row.text}</span>
                {row.scope ? (
                  <select
                    aria-label={`What Tic does: ${row.text}`}
                    value={row.effect as PolicyRule['effect']}
                    disabled={!live || busy}
                    onChange={(event) => void run({ do: 'policy.add', tic: tic.id, scope: row.scope!, effect: event.target.value as PolicyRule['effect'] }, 'Rule changed.')}
                    className={`${field} mt-1 min-h-11`}
                  >
                    {effectsFor('kind' in row.scope ? row.scope.kind : undefined).map((item) => <option key={item} value={item}>{EFFECT_WORDS[item]}</option>)}
                  </select>
                ) : (
                  <span className="block text-[13px] leading-5 text-ink-400">Allowed: you chose to remember it</span>
                )}
              </span>
              <IconButton
                icon={Trash2}
                label={`Remove rule: ${row.text}`}
                tip={row.effect === 'remembered' ? 'Forget this approval' : 'Remove rule'}
                tone="stop"
                className="!h-11 !w-11 shrink-0"
                disabled={!live || busy}
                onClick={() => void row.remove()}
              />
            </li>
          ))}
        </ul>
      )}

      <form noValidate onSubmit={(event) => void add(event)} className="space-y-3 rounded-2xl border border-ink-700 p-4" aria-label="Add a rule">
        <p className="text-[15px] font-medium text-ink-100">Add a rule</p>
        <Field label="For">
          <select value={choice} onChange={(event) => setChoice(event.target.value)} disabled={!live || busy || full} className={`${field} min-h-11`}>
            <optgroup label="Kinds of action">
              {(Object.keys(KIND_WORDS) as RuleKind[]).map((kind) => <option key={kind} value={`kind:${kind}`}>{KIND_WORDS[kind]}</option>)}
            </optgroup>
            <optgroup label="One tool">
              {toolNames.map((name) => <option key={name} value={`tool:${name}`}>{toolWords(name)}</option>)}
            </optgroup>
          </select>
        </Field>
        <Field label="What Tic does">
          <select value={choice === 'kind:buy' && effect === 'allow' ? 'ask' : effect} onChange={(event) => setEffect(event.target.value as PolicyRule['effect'])} disabled={!live || busy || full} className={`${field} min-h-11`}>
            {effectsFor(choice === 'kind:buy' ? 'buy' : undefined).map((item) => <option key={item} value={item}>{EFFECT_WORDS[item]}</option>)}
          </select>
        </Field>
        <p className="text-[13px] leading-5 text-ink-400">A rule for the same choice replaces the one already there.</p>
        {full && <p role="status" className="text-[13px] leading-5 text-ink-300">Keep to {POLICY_MAX} rules. Remove one to add another.</p>}
        <Button type="submit" icon={Plus} tone="go" filled className="min-h-11 w-full" busy={busy} disabled={!live || full}>Add rule</Button>
      </form>

      {problem && <ErrorLine message={problem} />}
      <p role="status" className="text-[13px] leading-5 text-ink-300">{saved}</p>
    </section>
  );
}
