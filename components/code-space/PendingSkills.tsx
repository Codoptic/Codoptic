'use client';

import { Check, ChevronRight, X } from 'lucide-react';
import { IconButton } from '@/components/ui';
import React, { useCallback, useEffect, useState } from 'react';
import { describeNetworkError } from '@/lib/code-space/client/networkError';

interface PendingSkill {
  name: string;
  description: string;
  content: string;
}

/**
 * Skills the agent wrote that wait for a decision (QA pass 3 X-08). Each shows its text; Approve makes it live, Reject deletes it. Only
 * a person can decide: the decision route needs the approval secret that this page holds and the agent's shell does not.
 */
export function PendingSkills({ rootPath, running }: { rootPath: string | undefined; running: boolean }) {
  const [skills, setSkills] = useState<PendingSkill[]>([]);
  const [problems, setProblems] = useState<string[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!rootPath) return;
    try {
      const response = await fetch(`/api/code-space/skills/pending?rootPath=${encodeURIComponent(rootPath)}`);
      if (!response.ok) return;
      const json = (await response.json()) as { skills?: PendingSkill[]; problems?: string[] };
      setSkills(json.skills ?? []);
      setProblems(json.problems ?? []);
    } catch {
      // The list is a convenience; a missed refresh is tried again when the run ends or the project changes.
    }
  }, [rootPath]);

  // A skill appears while a run writes it and is listed when the run ends, so the list refreshes at each end.
  useEffect(() => {
    if (!running) void load();
  }, [running, load]);

  const decide = async (name: string, decision: 'approve' | 'reject') => {
    if (!rootPath) return;
    setBusy(name);
    setError(null);
    try {
      const response = await fetch('/api/code-space/skills/pending/decision', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rootPath, name, decision }),
      });
      if (!response.ok) {
        const json = (await response.json().catch(() => ({}))) as { error?: string };
        setError(typeof json.error === 'string' ? json.error : 'The skill could not be updated.');
      }
    } catch (err) {
      setError(describeNetworkError(err));
    }
    await load();
    setBusy(null);
  };

  if (!skills.length && !problems.length) return null;
  return (
    <div role="region" aria-label="Skills waiting for approval" className="shrink-0 border-t border-ink-700 bg-ink-900">
      <div className="mx-auto w-full max-w-[780px] px-3 py-2 text-[13px] leading-5 text-ink-400 sm:px-6">
        <p>Skills the agent wrote, waiting for you</p>
        {skills.map((skill) => (
          <div key={skill.name}>
            <div className="flex min-w-0 items-center gap-2">
              <button type="button" aria-expanded={open === skill.name} onClick={() => setOpen(open === skill.name ? null : skill.name)} className="ui-row flex min-h-8 min-w-0 flex-1 items-center gap-2 text-left hover:text-ink-100">
                <ChevronRight size={14} aria-hidden className={`shrink-0 transition-transform duration-150 ${open === skill.name ? 'rotate-90' : ''}`} />
                <span className="shrink-0 font-medium text-ink-100">{skill.name}</span>
                <span className="min-w-0 truncate">{skill.description}</span>
              </button>
              <IconButton icon={X} label={`Reject skill ${skill.name}`} tip="Reject" tone="stop" size="sm" disabled={busy !== null} onClick={() => void decide(skill.name, 'reject')} />
              <IconButton icon={Check} label={`Approve skill ${skill.name}`} tip="Approve" tone="good" size="sm" disabled={busy !== null} onClick={() => void decide(skill.name, 'approve')} />
            </div>
            {open === skill.name ? <pre className="mb-2 max-h-48 overflow-auto whitespace-pre-wrap rounded-md bg-ink-950 p-3 text-ink-200">{skill.content}</pre> : null}
          </div>
        ))}
        {problems.map((problem) => <p key={problem} className="text-warn">{problem}</p>)}
        {error ? <p role="alert" className="text-danger">{error}</p> : null}
      </div>
    </div>
  );
}
