'use client';

import { useCallback, useEffect, useState } from 'react';
import type { LearningItem, Lesson, LearningProposal } from '@/lib/code-space/runtime/learning/learningStore';
import { Check, Pencil, Trash2, X } from 'lucide-react';
import { Button, Field, IconButton, field } from '@/components/ui';
import { MarkdownRenderer } from '@/components/markdown/MarkdownRenderer';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import type { ProjectChoice } from './runsApi';
import { LoadingRows } from './StatePanel';

/** What the Learning panel reads: the proposals waiting for a decision, and the approved lessons. */
interface LearningView {
  proposals: LearningProposal[];
  lessons: Lesson[];
}

const RELOAD_MS = 20_000;
const LESSON_NOTE = 'Approved lessons are notes, not instructions that override your request.';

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
export function LearningPanel({ projects, onAttention }: { projects: ProjectChoice[]; onAttention?: (count: number) => void }) {
  const [projectId, setProjectId] = useState('');
  const project = projects.find((item) => item.id === projectId) ?? projects[0];
  const rootPath = project?.rootPath;
  const [view, setView] = useState<LearningView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // Which item is being edited, and the text the person has typed for it so far.
  const [editing, setEditing] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [deleting, setDeleting] = useState<Lesson | null>(null);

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

  useEffect(() => {
    onAttention?.(view?.proposals.reduce((sum, proposal) => sum + proposal.items.length, 0) ?? 0);
  }, [view, onAttention]);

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
    setDrafts((current) => ({ ...current, [item.id]: item.kind === 'skill' ? item.body : item.kind === 'memory' ? item.content : item.text }));
  };

  if (!projects.length) return null;

  const proposals = view?.proposals ?? [];
  const lessons = view?.lessons ?? [];

  return (
    <section aria-label="Learned from runs" className="space-y-5">
      <div className="space-y-2">
        <p className="max-w-2xl text-[13px] leading-5 text-ink-400">
          After a run changes files and a check fails and then passes, or the agent had to correct itself, it may propose lessons, one skill, or a memory to save. Nothing is saved until you approve it. Later runs in the project use only what you approve here. {LESSON_NOTE}
        </p>
        {projects.length > 1 && (
          <Field label="Project" className="max-w-xs">
            <select className={field} value={project?.id ?? ''} onChange={(event) => setProjectId(event.target.value)}>
              {projects.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </Field>
        )}
      </div>

      {error && (
        <p role="alert" className="flex items-start gap-2 rounded-lg border border-danger/50 p-3 text-[13px] text-ink-200">
          <X size={16} aria-hidden className="mt-0.5 shrink-0 text-danger" />
          {error}
        </p>
      )}

      {!view && !error ? (
        <LoadingRows label="Loading proposals" rows={2} />
      ) : (
        <>
          <div className="space-y-3">
            <h2 className="text-sm font-semibold text-ink-100">Waiting for a decision <span className="font-normal tabular-nums text-ink-400">{proposals.length}</span></h2>
            {proposals.length === 0 ? (
              <p className="border-t border-ink-700 pt-3 text-[13px] text-ink-400">No proposals are waiting for a decision.</p>
            ) : (
              <ul className="space-y-3">
                {proposals.map((proposal) => (
                  <li key={proposal.id} className="rounded-lg border border-ink-700 p-3">
                    <p className="text-[13px] text-ink-400">
                      From run <code className="text-ink-200">{proposal.runId}</code>
                      {proposal.files.length ? <>, changed files: {proposal.files.join(', ')}</> : null}
                    </p>
                    <ul className="mt-2 space-y-3">
                      {proposal.items.map((item) => {
                        const kind = item.kind === 'lesson' ? 'lesson' : item.kind === 'memory' ? 'memory' : `skill ${item.name}`;
                        return (
                          <li key={item.id} className="space-y-2">
                            {item.kind === 'memory' ? (
                              <>
                                <p className="text-[13px] font-medium text-ink-200">Memory to save: {item.path}</p>
                                <p className="text-[13px] text-ink-400">Nothing is saved until you approve. The text below is exactly what is saved.</p>
                                {editing === item.id ? (
                                  <textarea aria-label="Edit the memory text" className={`${field} min-h-32 py-2 font-mono`} value={drafts[item.id] ?? item.content} onChange={(event) => setDrafts((current) => ({ ...current, [item.id]: event.target.value }))} />
                                ) : (
                                  <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-md bg-ink-950 p-2 font-mono text-[13px] text-ink-200">{item.content}</pre>
                                )}
                              </>
                            ) : item.kind === 'lesson' ? (
                              <>
                                <p className="text-[13px] font-medium text-ink-200">Lesson to keep</p>
                                {editing === item.id ? (
                                  <textarea aria-label="Edit the lesson text" className={`${field} min-h-20 py-2`} value={drafts[item.id] ?? item.text} onChange={(event) => setDrafts((current) => ({ ...current, [item.id]: event.target.value }))} />
                                ) : (
                                  <MarkdownRenderer markdown={item.text} className="rounded-md bg-ink-950 p-2 text-ink-200" contentClassName="text-[13px] leading-5" />
                                )}
                              </>
                            ) : (
                              <>
                                <p className="text-[13px] font-medium text-ink-200">Skill draft: {item.name}</p>
                                <p className="text-[13px] text-ink-400">Approving saves it to .codoptic/skills/{item.name}/SKILL.md. The text below is exactly what is saved.</p>
                                {editing === item.id ? (
                                  <textarea aria-label="Edit the skill steps" className={`${field} min-h-32 py-2 font-mono`} value={drafts[item.id] ?? item.body} onChange={(event) => setDrafts((current) => ({ ...current, [item.id]: event.target.value }))} />
                                ) : (
                                  <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-md bg-ink-950 p-2 font-mono text-[13px] text-ink-200">{item.content}</pre>
                                )}
                              </>
                            )}
                            <div className="flex flex-wrap items-center gap-1">
                              {editing === item.id ? (
                                <>
                                  <Button tone="go" filled disabled={busy !== null} aria-label={`Approve the edited ${kind}`} onClick={() => void send(item.id, { op: 'decide', proposalId: proposal.id, itemId: item.id, decision: 'approve', text: drafts[item.id] ?? '' })}>
                                    <Check size={16} aria-hidden /> Approve edited
                                  </Button>
                                  <IconButton icon={X} label="Cancel edit" tip="Stop editing" disabled={busy !== null} onClick={() => setEditing(null)} />
                                </>
                              ) : (
                                <>
                                  <Button tone="go" filled disabled={busy !== null} aria-label={`Approve ${kind}`} onClick={() => void send(item.id, { op: 'decide', proposalId: proposal.id, itemId: item.id, decision: 'approve' })}>
                                    <Check size={16} aria-hidden /> Approve
                                  </Button>
                                  <IconButton icon={Pencil} label={`Edit then approve ${kind}`} tip="Edit, then approve" tone="change" disabled={busy !== null} onClick={() => startEdit(item)} />
                                </>
                              )}
                              <IconButton icon={X} label={`Reject ${kind}`} tip="Reject this proposal" tone="stop" disabled={busy !== null} onClick={() => void send(item.id, { op: 'decide', proposalId: proposal.id, itemId: item.id, decision: 'reject' })} />
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="space-y-3">
            <h2 className="text-sm font-semibold text-ink-100">Approved lessons <span className="font-normal tabular-nums text-ink-400">{lessons.length}</span></h2>
            {lessons.length === 0 ? (
              <p className="border-t border-ink-700 pt-3 text-[13px] text-ink-400">None yet.</p>
            ) : (
              <ul>
                {lessons.map((lesson) => (
                  <li key={lesson.id} className="border-t border-ink-700 py-3">
                    <div className="flex items-start gap-3">
                      <div className="min-w-0 flex-1 space-y-1.5">
                        {editing === lesson.id ? (
                          <textarea aria-label="Edit this approved lesson" className={`${field} min-h-20 py-2`} value={drafts[lesson.id] ?? lesson.text} onChange={(event) => setDrafts((current) => ({ ...current, [lesson.id]: event.target.value }))} />
                        ) : (
                          <MarkdownRenderer markdown={lesson.text} className="text-ink-200" contentClassName="text-[13px] leading-5" />
                        )}
                        <p className="text-[13px] text-ink-400">From run {lesson.runId}</p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        {editing === lesson.id ? (
                          <>
                            <Button tone="go" filled disabled={busy !== null} onClick={() => void send(lesson.id, { op: 'updateLesson', lessonId: lesson.id, text: drafts[lesson.id] ?? '' })}>
                              Save lesson
                            </Button>
                            <IconButton icon={X} label="Cancel edit" tip="Stop editing" disabled={busy !== null} onClick={() => setEditing(null)} />
                          </>
                        ) : (
                          <IconButton icon={Pencil} label={`Edit lesson from run ${lesson.runId}`} tip="Edit this lesson" tone="change" disabled={busy !== null} onClick={() => { setEditing(lesson.id); setDrafts((current) => ({ ...current, [lesson.id]: lesson.text })); }} />
                        )}
                        <IconButton icon={Trash2} label={`Delete lesson from run ${lesson.runId}`} tip="Delete this lesson" tone="stop" disabled={busy !== null} onClick={() => setDeleting(lesson)} />
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}

      <ConfirmDialog
        open={deleting !== null}
        title="Delete this lesson?"
        confirmLabel="Delete lesson"
        message={deleting ? `The lesson from run ${deleting.runId} stops steering later runs in ${project?.name ?? 'this project'}. It cannot be restored; the run can propose it again.` : ''}
        onCancel={() => setDeleting(null)}
        onConfirm={() => {
          const lesson = deleting;
          setDeleting(null);
          if (lesson) void send(lesson.id, { op: 'deleteLesson', lessonId: lesson.id });
        }}
      />
    </section>
  );
}
