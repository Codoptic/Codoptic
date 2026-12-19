'use client';

import React, { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  addRule,
  fetchRules,
  removeRule,
  type PermissionRuleSet,
  type RuleEffect,
} from '@/lib/code-space/client/permissionRulesRequests';

const EFFECTS: Array<{ effect: RuleEffect; heading: string }> = [
  { effect: 'allow', heading: 'Allow' },
  { effect: 'ask', heading: 'Ask' },
  { effect: 'deny', heading: 'Deny' },
];

/**
 * The project's allow, ask and deny rules for the Code Space agent. Lists them by effect, lets the person remove
 * one, and adds a new one through the same routes the agent is held to. Server refusals are shown as they are.
 */
export function PermissionRulesPanel({ projectId }: { projectId: string | null }) {
  const [rules, setRules] = useState<PermissionRuleSet | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [effect, setEffect] = useState<RuleEffect>('allow');
  const [draft, setDraft] = useState('');

  useEffect(() => {
    setRules(null);
    setError(null);
    if (!projectId) return;
    let cancelled = false;
    setLoading(true);
    void fetchRules(projectId).then((outcome) => {
      if (cancelled) return;
      if (outcome.ok) setRules(outcome.rules);
      else setError(outcome.error);
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  const runChange = useCallback(
    async (change: () => Promise<{ ok: true; rules: PermissionRuleSet } | { ok: false; error: string }>) => {
      setBusy(true);
      setError(null);
      const outcome = await change();
      if (outcome.ok) setRules(outcome.rules);
      else setError(outcome.error);
      setBusy(false);
      return outcome.ok;
    },
    [],
  );

  if (!projectId) {
    return (
      <div role="region" aria-label="Permission rules" className="font-sans text-[12px] font-medium leading-5 text-[#8e8e93]">
        Open a project to see its permission rules.
      </div>
    );
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const rule = draft.trim();
    if (!rule || busy) return;
    const added = await runChange(() => addRule(projectId, effect, rule));
    if (added) setDraft('');
  };

  return (
    <div role="region" aria-label="Permission rules" className="flex flex-col gap-2 font-sans text-[12px] font-medium leading-5 text-[#8e8e93]">
      {loading ? <span>Loading rules…</span> : null}
      {error ? (
        <span role="alert" className="text-[#c9a46a]">
          {error}
        </span>
      ) : null}
      {rules
        ? EFFECTS.map(({ effect: groupEffect, heading }) => {
            const items = rules[groupEffect];
            return (
              <div key={groupEffect} role="group" aria-label={`${heading} rules`} className="flex flex-col gap-1">
                <span className="text-[11px] uppercase tracking-wider text-[#6e7681]">{heading}</span>
                {items.length === 0 ? <span>No {groupEffect} rules</span> : null}
                {items.length > 0 ? (
                  <ul className="flex flex-col gap-1">
                    {items.map((rule) => (
                      <li key={rule} className="flex min-w-0 items-center gap-2">
                        <code className="min-w-0 truncate text-[#d6d6d6]">{rule}</code>
                        <button
                          type="button"
                          aria-label={`Remove ${groupEffect} rule ${rule}`}
                          disabled={busy}
                          onClick={() => void runChange(() => removeRule(projectId, groupEffect, rule))}
                          className="ml-auto shrink-0 rounded-md border border-[#30363d] px-2 py-0.5 text-[12px] font-medium text-[#8e8e93] hover:bg-[#21262d] disabled:opacity-40"
                        >
                          Remove
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            );
          })
        : null}
      <form onSubmit={submit} className="flex flex-wrap items-center gap-1">
        <select
          aria-label="Rule effect"
          value={effect}
          disabled={busy}
          onChange={(event) => setEffect(event.target.value as RuleEffect)}
          className="rounded-md border border-[#30363d] bg-[#161b22] px-1 py-0.5 text-[12px] text-[#d6d6d6]"
        >
          <option value="allow">Allow</option>
          <option value="ask">Ask</option>
          <option value="deny">Deny</option>
        </select>
        <input
          type="text"
          aria-label="New permission rule"
          placeholder="Bash(git status)"
          value={draft}
          disabled={busy}
          onChange={(event) => setDraft(event.target.value)}
          className="min-w-0 flex-1 rounded-md border border-[#30363d] bg-[#161b22] px-2 py-0.5 text-[12px] text-[#d6d6d6]"
        />
        <button
          type="submit"
          disabled={busy || draft.trim() === ''}
          className="shrink-0 rounded-md border border-[#30363d] px-2 py-0.5 text-[12px] font-medium text-[#d6d6d6] hover:bg-[#21262d] disabled:opacity-40"
        >
          Add
        </button>
      </form>
    </div>
  );
}
