'use client';

import { ChevronLeft, ClipboardList, GitBranch, GitMerge, Hammer, ListPlus, MessageSquarePlus, RotateCw, Send, Trash2, Wand2, type LucideIcon } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Button, Dialog, IconButton } from '@/components/ui';
import type { ActResult, CopyView, PlanView } from '@/lib/remote/types';
import { send } from './connection';
import { keep, keptAt } from './kept';
import { ago, Counts, useNow, Waiting, Words } from './parts';
import { ConflictSheet } from './project/ConflictSheet';

/** Something a finished run leaves to decide, above the message box. */
export function DecideRow({ icon: Icon, title, hint, onOpen }: { icon: LucideIcon; title: string; hint: string; onOpen: () => void }) {
  return (
    <button type="button" aria-haspopup="dialog" onClick={onOpen} className="flex min-h-14 w-full items-center gap-3 rounded-xl border border-accent/60 bg-accent/10 px-4 py-2 text-left active:bg-accent/20">
      <Icon size={20} aria-hidden className="shrink-0 text-accent" />
      <span className="min-w-0 flex-1"><span className="block font-semibold text-ink-100">{title}</span><span className="block truncate text-sm text-ink-300">{hint}</span></span>
    </button>
  );
}
export const PLAN_ROW = { icon: ClipboardList, title: 'The plan is ready', hint: 'Read it, comment or build' };
export const COPY_ROW = { icon: GitBranch, title: 'Its work is on its own branch', hint: 'Look, merge or delete the copy' };

interface Note { step?: number; text: string }

async function read<T>(address: string): Promise<{ value: T } | { problem: string }> {
  const answer = await fetch(address).catch(() => null);
  if (answer?.ok) return { value: (await answer.json()) as T };
  const said = (await answer?.json().catch(() => null)) as { error?: { message?: string } } | null | undefined;
  return { problem: said?.error?.message ?? 'Your Mac did not answer.' };
}

/** The plan: read it, comment on it or on single steps, then send it back or build it. Comments not sent stay on this phone for a day. */
export function PlanSheet({ runId, live, onClose, onSaid }: { runId: string; live: boolean; onClose: () => void; onSaid: (result: ActResult) => void }) {
  const now = useNow(30_000);
  const [plan, setPlan] = useState<PlanView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [notes, setNotes] = useState<Note[]>(() => keptAt<Note[]>(`plan:${runId}`) ?? []);
  useEffect(() => keep(`plan:${runId}`, notes), [runId, notes]);
  const [writing, setWriting] = useState<Note | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(async (version?: number) => {
    setProblem(null);
    const answer = await read<PlanView>(`/api/phone/runs/${encodeURIComponent(runId)}/plan${version ? `?version=${version}` : ''}`);
    if ('value' in answer) setPlan(answer.value);
    else setProblem(answer.problem);
  }, [runId]);
  useEffect(() => void load(), [load]);

  const act = async (name: string, body: Record<string, unknown>) => {
    setBusy(name);
    setProblem(null);
    const result = await send('act', { ...body, runId });
    setBusy(null);
    if (!result.ok) return setProblem(result.said);
    setNotes([]);
    onSaid(result);
    onClose();
  };
  const newest = !plan || plan.version === plan.versions.length;
  const about = (note: Note) => (note.step === undefined ? 'Whole plan' : plan?.steps[note.step]?.title ?? 'A step');
  const actions = !plan ? undefined : writing ? (
    <form className="flex w-full flex-col gap-2" onSubmit={(event) => { event.preventDefault(); if (!writing.text.trim()) return; setNotes([...notes, { ...writing, text: writing.text.trim() }]); setWriting(null); }}>
      <label className="block">
        <span className="mb-1 block truncate text-sm text-ink-300">{about(writing)}</span>
        <textarea autoFocus rows={3} maxLength={1_000} value={writing.text} onChange={(event) => setWriting({ ...writing, text: event.target.value })} placeholder="What should be different?" className="block w-full resize-none rounded-xl border border-ink-600 bg-ink-950 px-3 py-2 text-base leading-6 text-ink-100 placeholder:text-ink-500" />
      </label>
      <div className="flex gap-3"><Button className="flex-1" onClick={() => setWriting(null)}>Cancel</Button><Button type="submit" tone="go" filled className="flex-1" disabled={!writing.text.trim()}>Add comment</Button></div>
    </form>
  ) : !newest ? (
    <div className="flex justify-center"><IconButton icon={ChevronLeft} label="Back to the newest version" tip="Back to the newest version" className="!h-11 !w-11" onClick={() => void load()} /></div>
  ) : notes.length ? (
    <Button icon={Send} tone="go" filled className="min-h-12 w-full !text-base" busy={busy === 'revise'} disabled={!live || busy !== null} onClick={() => void act('revise', { do: 'revise', version: plan.version, comments: notes })}>{notes.length === 1 ? 'Send 1 comment' : `Send ${notes.length} comments`}</Button>
  ) : (
    <div className="flex w-full gap-3">
      <IconButton icon={MessageSquarePlus} label="Comment" tip="Comment on the plan" className="!h-11 !w-11" disabled={busy !== null} onClick={() => setWriting({ text: '' })} />
      <Button icon={Hammer} tone="go" filled className="min-h-12 flex-[1.4] !text-base" busy={busy === 'build'} disabled={!live || busy !== null} onClick={() => void act('build', { do: 'build' })}>Build it</Button>
    </div>
  );

  return (
    <Dialog title="Plan" description={plan && plan.versions.length > 1 ? `Version ${plan.version} of ${plan.versions.length}` : undefined} onClose={onClose} width={900} actions={actions}>
      {problem && <p role="alert" className="mb-3 flex flex-wrap items-center gap-x-3 text-danger">{problem}{!plan && <IconButton icon={RotateCw} className="!h-11 !w-11" tone="warn" label="Try again" tip="Load the plan again" onClick={() => void load()} />}</p>}
      {!plan && !problem && <Waiting what="The plan" onRetry={() => void load()} />}
      {plan && (
        <div className="space-y-6">
          {notes.length > 0 && (
            <ul className="divide-y divide-ink-700 border-y border-ink-700" aria-label="Your comments">
              {notes.map((note, index) => (
                <li key={`${index}:${note.text}`} className="flex items-start gap-2 py-1 text-sm leading-5">
                  <span className="min-w-0 flex-1 break-words py-2 text-ink-100"><span className="block text-ink-400">{about(note)}</span>{note.text}</span>
                  <IconButton icon={Trash2} label="Remove this comment" tone="stop" className="!h-11 !w-11" onClick={() => setNotes(notes.filter((_, at) => at !== index))} />
                </li>
              ))}
            </ul>
          )}
          {newest && plan.steps.length > 0 && (
            <section aria-label="Steps">
              <h3 className="text-base font-semibold text-ink-100">Steps</h3>
              <ol className="mt-1 divide-y divide-ink-700">
                {plan.steps.map((step) => (
                  <li key={step.index}>
                    <button type="button" aria-label={`Comment on: ${step.title}`} onClick={() => setWriting({ step: step.index, text: '' })} className="flex min-h-12 w-full items-center gap-3 py-2 text-left text-base leading-6 text-ink-100 active:bg-ink-800">
                      <span className="min-w-0 flex-1 break-words">{step.title}</span>
                      <MessageSquarePlus size={20} aria-hidden className={notes.some((note) => note.step === step.index) ? 'shrink-0 text-accent' : 'shrink-0 text-ink-400'} />
                    </button>
                  </li>
                ))}
              </ol>
            </section>
          )}
          <Words text={plan.text} />
          {plan.versions.length > 1 && (
            <section aria-label="Versions">
              <h3 className="text-base font-semibold text-ink-100">Versions</h3>
              <ol className="mt-1 divide-y divide-ink-700">
                {plan.versions.map((item) => (
                  <li key={item.version}>
                    <button type="button" aria-current={item.version === plan.version ? 'true' : undefined} disabled={item.version === plan.version} onClick={() => void load(item.version)} className="block min-h-12 w-full py-2 text-left text-sm leading-5 text-ink-300 active:bg-ink-800 disabled:text-ink-400">
                      <span className="block text-base text-ink-100">Version {item.version}<span className="ml-2 text-sm text-ink-400">{item.version === plan.version ? 'shown' : ago(item.at, now)}</span></span>
                      {item.asked && <span className="block break-words">You asked: {item.asked}</span>}
                      {item.changed && <span className="block break-words text-ink-400">{item.changed}</span>}
                    </button>
                  </li>
                ))}
              </ol>
            </section>
          )}
        </div>
      )}
    </Dialog>
  );
}

/** The session's own copy of the project: what is on its branch, and merging it or deleting the folder. */
export function CopySheet({ runId, live, onClose, onSaid }: { runId: string; live: boolean; onClose: () => void; onSaid: (result: ActResult) => void }) {
  const [copy, setCopy] = useState<CopyView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [step, setStep] = useState<'look' | 'conflict' | 'lose'>('look');
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(async () => {
    setProblem(null);
    const answer = await read<CopyView>(`/api/phone/runs/${encodeURIComponent(runId)}/copy`);
    if ('value' in answer) setCopy(answer.value);
    else setProblem(answer.problem);
  }, [runId]);
  useEffect(() => void load(), [load]);
  const act = async (name: string, body: Record<string, unknown>) => {
    setBusy(name);
    setProblem(null);
    const result = await send('act', { ...body, runId });
    setBusy(null);
    if (result.ok) {
      onSaid(result);
      return onClose();
    }
    setProblem(result.said);
    setStep(result.code === 'conflict' ? 'conflict' : result.code === 'would_lose' ? 'lose' : 'look');
  };
  const off = !live || busy !== null;
  const into = copy?.into;
  const [settling, setSettling] = useState(false);
  const actions = !copy ? undefined : step === 'conflict' ? (
    <><Button className="flex-1" onClick={() => { setProblem(null); setStep('look'); }}>Not now</Button><Button tone="go" filled className="flex-1" disabled={off || !copy.projectId} onClick={() => setSettling(true)}>Settle the conflicts</Button><Button icon={Wand2} className="flex-1" busy={busy === 'solve'} disabled={off} onClick={() => { if (window.confirm('Choices made on this phone are not used. The agent resolves the conflicts from the branch. Continue?')) void act('solve', { do: 'say', mode: 'code', text: `Merge the branch ${into} into this branch, resolve the conflicts so both sides' work is kept, run the project's checks, and commit. Do not change ${into} itself.` }); }}>Let the agent solve it</Button></>
  ) : step === 'lose' ? (
    <><Button className="flex-1" onClick={() => { setProblem(null); setStep('look'); }}>Keep the copy</Button><Button icon={Trash2} tone="stop" filled className="flex-1" busy={busy === 'force'} disabled={off} onClick={() => void act('force', { do: 'copy', to: 'delete', force: true })}>Delete anyway</Button></>
  ) : (
    <>
      {copy.folder && <Button icon={Trash2} tone="stop" className="flex-1" busy={busy === 'delete'} disabled={off} onClick={() => void act('delete', { do: 'copy', to: 'delete' })}>Delete copy</Button>}
      {copy.files.length > 0 && <Button icon={ListPlus} className="min-w-0 flex-1" busy={busy === 'queue'} disabled={off} onClick={() => void act('queue', { do: 'copy', to: 'queue' })}><span className="truncate">Add to the merge queue</span></Button>}
      {into && <Button icon={GitMerge} tone="go" filled className="min-w-0 flex-[1.4]" busy={busy === 'merge'} disabled={off || !copy.files.length} onClick={() => void act('merge', { do: 'copy', to: 'merge' })}><span className="truncate">Merge into {into}</span></Button>}
    </>
  );
  return (
    <Dialog title="Its own copy" description={copy ? <span className="break-all">Branch {copy.branch}</span> : undefined} onClose={onClose} actions={actions && <div className="flex w-full gap-3">{actions}</div>}>
      {problem && <p role="alert" className="mb-3 break-words text-danger">{problem}</p>}
      {!copy && !problem && <Waiting what="The copy" onRetry={() => void load()} />}
      {copy && !copy.files.length && <p className="text-base text-ink-300">{into ? `Nothing on it that ${into} does not have.` : 'Nothing committed on it yet.'}</p>}
      {copy && copy.files.length > 0 && (
        <ul className="divide-y divide-ink-700" aria-label="Files on the branch">
          {copy.files.map((file) => <li key={file.path} className="flex min-h-11 items-center gap-3 text-sm"><span className="min-w-0 flex-1 break-all py-2 font-mono text-[13px] text-ink-100">{file.path}</span><Counts added={file.added} removed={file.removed} /></li>)}
        </ul>
      )}
      {copy?.folder && <p className="mt-3 text-sm leading-5 text-ink-400">Deleting the copy removes only its folder. The branch keeps the work.</p>}
      {settling && copy?.projectId && copy.sessionId && (
        <ConflictSheet projectId={copy.projectId} sessionId={copy.sessionId} onClose={() => setSettling(false)} onDone={(said) => { setSettling(false); setStep('look'); setProblem(null); setCopy(null); void load(); onSaid({ ok: true, said }); }} />
      )}
    </Dialog>
  );
}
