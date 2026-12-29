'use client';

import { ChevronDown, ChevronUp, Lock, Pencil, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Button, IconButton } from '@/components/ui';
import { MarkdownRenderer } from '@/components/markdown/MarkdownRenderer';
import type { Skill, SkillWordsShape } from '@/lib/tic/skillFacts';
import type { TicProfile } from '@/lib/tic/types';
import { SkillForm } from './SkillForm';
import { EmptyNote, type Act } from './shared';

/** Tic's saved how-tos. The person can read, change or remove any of them. Nothing here saves one by itself. */
export function SkillsPanel({ tic, skills, live, act, onShowHow }: { tic: TicProfile; skills: Skill[]; live: boolean; act: Act; onShowHow: () => void }) {
  const how = <Button className="min-h-11" disabled={!live} onClick={onShowHow}>Show Tic how</Button>;
  if (skills.length === 0) {
    return (
      <div className="space-y-3">
        {how}
        <EmptyNote>After Tic finishes a task that took a few steps, tap Save as a skill on its reply, or show Tic a task once with Show Tic how. Nothing is kept until you tap Keep.</EmptyNote>
      </div>
    );
  }
  return (
    <div className="space-y-3">
      {how}
      <ul aria-label="Saved how-tos" className="space-y-3">
        {skills.map((skill) => <SkillRow key={skill.id} tic={tic} skill={skill} live={live} act={act} />)}
      </ul>
    </div>
  );
}

function SkillRow({ tic, skill, live, act }: { tic: TicProfile; skill: Skill; live: boolean; act: Act }) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const save = async (words: SkillWordsShape): Promise<string | null> => {
    const reply = await act({ do: 'skill.edit', tic: tic.id, id: skill.id, name: words.name, when: words.when, steps: words.steps });
    if (reply.ok) setEditing(false);
    return reply.ok ? null : reply.error;
  };
  const remove = async () => {
    setBusy(true);
    const reply = await act({ do: 'skill.remove', tic: tic.id, id: skill.id });
    setBusy(false);
    if (!reply.ok) setProblem(reply.error);
  };

  return (
    <li className="rounded-2xl border border-ink-700 p-3.5">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className="break-words text-base font-medium leading-6 text-ink-100">{skill.name}</p>
          {skill.when && <p className="mt-0.5 break-words text-[15px] leading-6 text-ink-300">{skill.when}</p>}
          <p className="mt-1 flex flex-wrap items-center gap-x-2 text-[13px] leading-5 text-ink-400">
            {skill.outside && <span>Made from words someone else wrote</span>}
            {skill.private && <span className="inline-flex items-center gap-1"><Lock size={12} aria-hidden />Only read on this Mac</span>}
          </p>
        </div>
        <IconButton icon={Pencil} label={`Change: ${skill.name}`} tip="Change" tone="change" className="!h-11 !w-11 shrink-0" disabled={!live || busy} onClick={() => setEditing(true)} />
        <IconButton icon={Trash2} label={`Delete: ${skill.name}`} tip="Delete" tone="stop" className="!h-11 !w-11 shrink-0" disabled={!live || busy} onClick={() => setRemoving(true)} />
      </div>
      <IconButton icon={open ? ChevronUp : ChevronDown} label={open ? `Hide steps for ${skill.name}` : `Show steps for ${skill.name}`} tip={open ? 'Hide steps' : 'Show steps'} tone="plain" className="mt-2 !h-11 !w-11" aria-expanded={open} onClick={() => setOpen((now) => !now)} />
      {open && <MarkdownRenderer markdown={skill.steps} className="mt-2 text-ink-200" contentClassName="text-[15px] leading-6" />}
      {removing && (
        <div className="mt-3 flex flex-wrap items-center justify-end gap-2 border-t border-ink-700 pt-3">
          <span className="mr-auto text-[15px] text-ink-200">Delete this how-to?</span>
          <Button className="min-h-11" onClick={() => setRemoving(false)} disabled={busy}>Keep it</Button>
          <Button tone="stop" filled className="min-h-11" busy={busy} onClick={() => void remove()}>Delete</Button>
        </div>
      )}
      {problem && <p role="alert" className="mt-2 text-[13px] text-danger">{problem}</p>}
      {editing && (
        <SkillForm
          key={skill.updatedAt}
          title="Change this how-to"
          description="Check the words, then keep the change."
          initial={{ name: skill.name, when: skill.when, steps: skill.steps }}
          outside={skill.outside === true}
          private={skill.private === true}
          onSave={save}
          onClose={() => setEditing(false)}
        />
      )}
    </li>
  );
}
