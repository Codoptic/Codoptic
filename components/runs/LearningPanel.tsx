'use client';

import { useCallback, useEffect, useState } from 'react';
import type { LearningItem, Lesson, LearningProposal } from '@/lib/code-space/runtime/learning/learningStore';
import type { ProjectChoice } from './runsApi';
import { Button, field } from './ui';

/** What the Learning panel reads: the proposals waiting for a decision, and the approved lessons. */
interface LearningView {
  proposals: LearningProposal[];
  lessons: Lesson[];
}

const RELOAD_MS = 20_000;

type Outcome = { ok: true; body: unknown } | { ok: false; error: string };

async function request(url: string, init?: RequestInit): Promise<Outcome> {
  try {
    const response = await fetch(url, { ...init, headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) } });
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    if (!response.ok) return { ok: false, error: typeof body.error === 'string' ? body.error : 'The change was not saved.' };
    return { ok: true, body };
  } catch {
    return { ok: false, error: 'The change was not saved. Check that Codoptic is still running.' };
  }
}

/**
 * Lessons and skill drafts that finished runs proposed for a project. Each one shows the exact text that would be stored,
 * and the run and files it came from. Nothing is used by later runs until a person approves it here.
 */
export function LearningPanel({ projects }: { projects: ProjectChoice[] }) {
  const [projectId, setProjectId] = useState('');
  const project = projects.find((item) => item.id === projectId) ?? projects[0];
  const rootPath = project?.rootPath;
  const [view, setView] = useState<LearningView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // Which item is being edited, and the text the person has typed for it so far.
  const [editing, setEditing] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    if (!rootPath) return;
    const result = await request(`/api/code-space/learning?rootPath=${encodeURIComponent(rootPath)}`);
    // A refused decision keeps its own message: a reload that succeeds must not clear it.
    if (result.ok) setView(result.body as LearningView);
    else setError(result.error);
  }, [rootPath]);

  useEffect(() => {
    setView(null);
    void load();
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'hidden') void load();
    }, RELOAD_MS);
    return () => window.clearInterval(timer);
  }, [load]);

  const send = async (key: string, payload: Record<string, unknown>) => {
    if (!rootPath) return;
    setBusy(key);
    setError(null);
    const result = await request('/api/code-space/learning/decision', { method: 'POST', body: JSON.stringify({ rootPath, ...payload }) });
    setBusy(null);
    setEditing(null);
    await load();
    if (!result.ok) setError(result.error);
  };

  const startEdit = (item: LearningItem) => {
    setEditing(item.id);
    setDrafts((current) => ({ ...current, [item.id]: item.kind === 'skill' ? item.body : item.text }));
  };

  if (!projects.length) return null;

  const proposals = view?.proposals ?? [];
  const lessons = view?.lessons ?? [];

  return (
    <section aria-labelledby="learning-heading" className="space-y-3">
      <div>
        <h2 id="learning-heading" className="mb-1 text-[15px] font-semibold">Learned from runs</h2>
        <p className="text-[13px] text-[var(--rl-muted)]">
          After a run changes files and a check fails and then passes, or the agent had to correct itself, it may propose lessons and one skill. Later runs in the project use only what you approve here. Approved lessons are notes, not instructions that override your request.
        </p>
      </div>

      {projects.length > 1 && (
        <label className="flex max-w-sm flex-col gap-1 text-[13px] text-[var(--rl-muted)]">
          Project
          <select className={field} value={project?.id ?? ''} onChange={(event) => setProjectId(event.target.value)}>
            {projects.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
      )}

      {error && (
        <p role="alert" className="rounded-md border border-[var(--rl-edit)] px-3 py-2 text-[13px]">
          {error}
        </p>
      )}

      {proposals.length === 0 ? (
        <p className="text-[13px] text-[var(--rl-muted)]">No proposals are waiting for a decision.</p>
      ) : (
        <ul className="space-y-3">
          {proposals.map((proposal) => (
            <li key={proposal.id} className="rounded-md border border-[var(--rl-rule)] p-3">
              <p className="text-[13px] text-[var(--rl-muted)]">
                From run <code className="text-[var(--rl-text)]">{proposal.runId}</code>
                {proposal.files.length ? <>, changed files: {proposal.files.join(', ')}</> : null}
              </p>
              <ul className="mt-2 space-y-3">
                {proposal.items.map((item) => (
                  <li key={item.id} className="space-y-2">
                    {item.kind === 'lesson' ? (
                      <>
                        <p className="text-[13px] font-medium">Lesson to keep</p>
                        {editing === item.id ? (
                          <textarea aria-label="Edit the lesson text" className={`${field} min-h-20 py-2`} value={drafts[item.id] ?? item.text} onChange={(event) => setDrafts((current) => ({ ...current, [item.id]: event.target.value }))} />
                        ) : (
                          <pre className="whitespace-pre-wrap rounded-md bg-[var(--rl-ground)] p-2 text-[13px]">{item.text}</pre>
                        )}
                      </>
                    ) : (
                      <>
                        <p className="text-[13px] font-medium">Skill draft: {item.name}</p>
                        <p className="text-[13px] text-[var(--rl-muted)]">Approving saves it to .codoptic/skills/{item.name}/SKILL.md. The text below is exactly what is saved.</p>
                        {editing === item.id ? (
                          <textarea aria-label="Edit the skill steps" className={`${field} min-h-32 py-2 font-mono`} value={drafts[item.id] ?? item.body} onChange={(event) => setDrafts((current) => ({ ...current, [item.id]: event.target.value }))} />
                        ) : (
                          <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-md bg-[var(--rl-ground)] p-2 text-[13px]">{item.content}</pre>
                        )}
                      </>
                    )}
                    <div className="flex flex-wrap gap-2">
                      {editing === item.id ? (
                        <Button primary disabled={busy !== null} aria-label={`Approve the edited ${item.kind === 'lesson' ? 'lesson' : 'skill'}`} onClick={() => void send(item.id, { op: 'decide', proposalId: proposal.id, itemId: item.id, decision: 'approve', text: drafts[item.id] ?? '' })}>
                          Approve edited
                        </Button>
                      ) : (
                        <Button primary disabled={busy !== null} aria-label={`Approve ${item.kind === 'lesson' ? 'lesson' : `skill ${item.name}`}`} onClick={() => void send(item.id, { op: 'decide', proposalId: proposal.id, itemId: item.id, decision: 'approve' })}>
                          Approve
                        </Button>
                      )}
                      {editing === item.id ? (
                        <Button disabled={busy !== null} onClick={() => setEditing(null)}>
                          Cancel edit
                        </Button>
                      ) : (
                        <Button disabled={busy !== null} aria-label={`Edit then approve ${item.kind === 'lesson' ? 'lesson' : `skill ${item.name}`}`} onClick={() => startEdit(item)}>
                          Edit then approve
                        </Button>
                      )}
                      <Button disabled={busy !== null} aria-label={`Reject ${item.kind === 'lesson' ? 'lesson' : `skill ${item.name}`}`} onClick={() => void send(item.id, { op: 'decide', proposalId: proposal.id, itemId: item.id, decision: 'reject' })}>
                        Reject
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}

      <div className="space-y-2">
        <h3 className="text-[13px] font-semibold">Approved lessons ({lessons.length})</h3>
        {lessons.length === 0 ? (
          <p className="text-[13px] text-[var(--rl-muted)]">None yet.</p>
        ) : (
          <ul className="space-y-2">
            {lessons.map((lesson) => (
              <li key={lesson.id} className="rounded-md border border-[var(--rl-rule)] p-3 space-y-2">
                {editing === lesson.id ? (
                  <textarea aria-label="Edit this approved lesson" className={`${field} min-h-20 py-2`} value={drafts[lesson.id] ?? lesson.text} onChange={(event) => setDrafts((current) => ({ ...current, [lesson.id]: event.target.value }))} />
                ) : (
                  <p className="whitespace-pre-wrap text-[13px]">{lesson.text}</p>
                )}
                <p className="text-[13px] text-[var(--rl-muted)]">From run {lesson.runId}</p>
                <div className="flex flex-wrap gap-2">
                  {editing === lesson.id ? (
                    <>
                      <Button primary disabled={busy !== null} onClick={() => void send(lesson.id, { op: 'updateLesson', lessonId: lesson.id, text: drafts[lesson.id] ?? '' })}>
                        Save lesson
                      </Button>
                      <Button disabled={busy !== null} onClick={() => setEditing(null)}>
                        Cancel edit
                      </Button>
                    </>
                  ) : (
                    <Button disabled={busy !== null} aria-label={`Edit lesson from run ${lesson.runId}`} onClick={() => { setEditing(lesson.id); setDrafts((current) => ({ ...current, [lesson.id]: lesson.text })); }}>
                      Edit
                    </Button>
                  )}
                  <Button disabled={busy !== null} aria-label={`Delete lesson from run ${lesson.runId}`} onClick={() => void send(lesson.id, { op: 'deleteLesson', lessonId: lesson.id })}>
                    Delete
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
