'use client';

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
    <div role="region" aria-label="Skills waiting for approval" className="flex flex-col gap-1.5 border-t border-[#242424] bg-[#0d1117] px-3 py-2 font-sans text-[12px] leading-5 text-[#8e8e93]">
      <span className="text-[11px] uppercase tracking-wider text-[#6e7681]">Skills the agent wrote, waiting for you</span>
      {skills.map((skill) => (
        <div key={skill.name} className="flex flex-col gap-1">
          <div className="flex min-w-0 items-center gap-2">
            <button type="button" aria-expanded={open === skill.name} onClick={() => setOpen(open === skill.name ? null : skill.name)} className="min-w-0 truncate text-left font-medium text-[#d6d6d6] hover:text-white">
              {skill.name}
            </button>
            <span className="min-w-0 truncate">{skill.description}</span>
            <button type="button" aria-label={`Approve skill ${skill.name}`} disabled={busy !== null} onClick={() => void decide(skill.name, 'approve')} className="ml-auto shrink-0 rounded-md border border-[#2f5d3a] px-2 py-0.5 font-medium text-[#7ee787] hover:bg-[#12261a] disabled:opacity-40">
              Approve
            </button>
            <button type="button" aria-label={`Reject skill ${skill.name}`} disabled={busy !== null} onClick={() => void decide(skill.name, 'reject')} className="shrink-0 rounded-md border border-[#5b1d1d] px-2 py-0.5 font-medium text-[#ffa198] hover:bg-[#2a1214] disabled:opacity-40">
              Reject
            </button>
          </div>
          {open === skill.name ? <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-md bg-[#0b0f14] p-2 text-[11px] text-[#c9d1d9]">{skill.content}</pre> : null}
        </div>
      ))}
      {problems.map((problem) => (
        <span key={problem} className="text-[#c9a46a]">{problem}</span>
      ))}
      {error ? <span role="alert" className="text-[#ffa198]">{error}</span> : null}
    </div>
  );
}
