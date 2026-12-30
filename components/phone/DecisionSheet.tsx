'use client';

import { Check, CheckCheck, FileDiff, Fingerprint, Laptop, ListChecks, Play, ShieldAlert, ShieldCheck, Square, Undo2, X } from 'lucide-react';
import { useState } from 'react';
import { ServerQuestionForm } from '@/components/code-space/ServerQuestionForm';
import { Button, Dialog, IconButton } from '@/components/ui';
import type { ActResult, NeedView } from '@/lib/remote/types';
import { confirmWithPasskey, send } from './connection';
import { ago, useNow } from './parts';
import { QuestionSheet } from './QuestionSheet';

/** One thing that waits for the person, with everything needed to decide it, and the answers in reach of a thumb. */
export function DecisionSheet(props: { need: NeedView; live: boolean; onClose: () => void; onDone: (result: Extract<ActResult, { ok: true }>) => void; onChanges: () => void; onReview?: () => void }) {
  return props.need.questions?.length ? <QuestionSheet {...props} need={props.need} questions={props.need.questions} /> : <OneDecision {...props} />;
}

function OneDecision({ need, live, onClose, onDone, onChanges, onReview }: { need: NeedView; live: boolean; onClose: () => void; onDone: (result: Extract<ActResult, { ok: true }>) => void; onChanges: () => void; onReview?: () => void }) {
  const { message } = need;
  const now = useNow(1_000);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picks, setPicks] = useState<string[]>([]);
  const [own, setOwn] = useState('');
  const [other, setOther] = useState(false);
  // "Drop them" asks once more: it undoes the run's changes, which the person may not have read.
  const [dropping, setDropping] = useState(false);

  const run = async (name: string, body: Record<string, unknown>, confirmFor?: string) => {
    setBusy(name);
    setError(null);
    const refused = confirmFor ? await confirmWithPasskey(confirmFor) : null;
    const result: ActResult = refused ? { ok: false, code: 'confirm', said: refused } : await send('act', body);
    setBusy(null);
    if (result.ok) onDone(result);
    else setError(result.said);
  };

  const off = !live || busy !== null;
  const words = own.trim();
  const approve = (site: boolean) => run(site ? 'site' : 'approve', { do: 'approve', toolCallId: need.toolCallId, ...(site ? { site } : {}) }, need.critical ? need.toolCallId : undefined);
  const left = need.expiresAt ? need.expiresAt - now : null;

  const actions = (() => {
    if (other) {
      const body = need.kind === 'approval' ? { do: 'decline', toolCallId: need.toolCallId, say: words } : need.kind === 'question' ? { do: 'answer', runId: need.runId, questionId: need.questionId, picks: [], text: words } : { do: 'say', runId: need.runId, text: words };
      return (
        <>
          <IconButton icon={Undo2} label="Back" tip="Back" className="!h-11 !w-11" disabled={busy !== null} onClick={() => setOther(false)} />
          <Button tone="go" filled className="flex-[2]" busy={busy === 'other'} disabled={off || !words} onClick={() => void run('other', body)}>{need.kind === 'approval' ? 'Decline and send' : 'Send'}</Button>
        </>
      );
    }
    // A server's question carries its own buttons, beside its fields.
    if (need.form) return null;
    switch (need.kind) {
      case 'approval':
        return (
          <div className="flex w-full flex-col gap-2">
            {need.site && !need.atMac && <Button tone="good" className="w-full" busy={busy === 'site'} disabled={off} onClick={() => void approve(true)}>Approve, and allow this site for this work</Button>}
            <div className="flex gap-3">
              <Button icon={X} className="flex-1" busy={busy === 'decline'} disabled={off} onClick={() => void run('decline', { do: 'decline', toolCallId: need.toolCallId })}>Decline</Button>
              {!need.atMac && <Button icon={need.critical ? Fingerprint : Check} tone="good" filled className="flex-[1.4]" busy={busy === 'approve'} disabled={off} onClick={() => void approve(false)}>Approve</Button>}
            </div>
            {(need.forRun || need.rule) && (
              <div className="flex flex-wrap gap-x-3">
                {need.forRun && <Button icon={CheckCheck} className="min-h-11 flex-1" busy={busy === 'run'} disabled={off} onClick={() => void run('run', { do: 'approve', toolCallId: need.toolCallId, keep: 'run' }, need.critical ? need.toolCallId : undefined)}>Until this work ends</Button>}
                {need.rule && <Button icon={ShieldCheck} className="min-h-11 flex-1" busy={busy === 'always'} disabled={off} onClick={() => void run('always', { do: 'approve', toolCallId: need.toolCallId, keep: 'always' }, need.critical ? need.toolCallId : undefined)}>Always here</Button>}
              </div>
            )}
            {/* Quiet on purpose: turning Full access on is a choice for the whole Mac, not the first thing to reach for. */}
            {!need.atMac && <button type="button" disabled={off} onClick={() => void run('full', { do: 'access', full: true, toolCallId: 'full-access' }, 'full-access')} className="min-h-11 self-center px-3 text-sm text-ink-300 underline underline-offset-4 disabled:opacity-50">Stop asking: turn on Full access</button>}
          </div>
        );
      case 'question':
        return message.choices.length || !need.several ? (
          <Button tone="go" filled className="w-full" busy={busy === 'answer'} disabled={off || (!picks.length && !words)} onClick={() => void run('answer', { do: 'answer', runId: need.runId, questionId: need.questionId, picks, ...(words ? { text: words } : {}) })}>
            {picks.length > 1 ? `Send ${picks.length} answers` : 'Send answer'}
          </Button>
        ) : null;
      case 'review':
        return dropping ? (
          <>
            <Button className="flex-1" busy={busy === 'drop'} onClick={() => setDropping(false)}>Keep them</Button>
            <Button icon={Undo2} tone="stop" filled className="flex-[1.4]" busy={busy === 'drop'} disabled={off} onClick={() => void run('drop', { do: 'review', runId: need.runId, keep: false })}>Yes, drop them</Button>
          </>
        ) : (
          <>
            <Button icon={Undo2} tone="stop" className="flex-1 border border-ink-600" disabled={off} onClick={() => setDropping(true)}>Drop them</Button>
            <Button icon={Check} tone="good" filled className="flex-[1.4]" busy={busy === 'keep'} disabled={off} onClick={() => void run('keep', { do: 'review', runId: need.runId, keep: true })}>Keep and check</Button>
          </>
        );
      default:
        return <Button icon={Play} tone="go" filled className="w-full" busy={busy === 'go'} disabled={off} onClick={() => void run('go', { do: 'say', runId: need.runId, text: message.choices[0]?.say ?? 'Carry on.' })}>{message.choices[0]?.label ?? 'Carry on'}</Button>;
    }
  })();

  return (
    <Dialog title={message.headline} description={<span className="line-clamp-2">{need.project}: {need.task}</span>} onClose={onClose} actions={actions && <div className="flex w-full gap-3">{actions}</div>}>
      <div className="space-y-4 text-base leading-6">
        {need.critical && !need.atMac && (
          <p className="flex items-start gap-2 text-danger"><ShieldAlert size={20} aria-hidden className="mt-0.5 shrink-0" /><span><strong className="font-semibold">Critical.</strong> It can reach outside the project or act as you, so approving asks for your passkey.</span></p>
        )}
        {need.atMac && <p className="flex items-start gap-2 text-warn"><Laptop size={20} aria-hidden className="mt-0.5 shrink-0" />This has to be set up at your Mac. From here you can only decline it.</p>}
        {need.form && !other && <ServerQuestionForm question={need.form} disabled={off} onSend={(values) => void run('approve', { do: 'approve', toolCallId: need.toolCallId, values })} onDecline={() => void run('decline', { do: 'decline', toolCallId: need.toolCallId })} />}
        {message.body && !need.form && <p className="whitespace-pre-line break-words text-ink-100">{message.body}</p>}
        {message.detail && <pre className="max-h-[40dvh] overflow-auto whitespace-pre-wrap rounded-lg bg-ink-850 p-3 font-mono text-[13px] leading-5 text-ink-100 [overflow-wrap:anywhere]">{message.detail}</pre>}
        {need.rule && <p className="break-words text-sm leading-5 text-ink-400">“Always here” saves the rule <span className="font-mono text-[13px]">{need.rule}</span> for this project.</p>}
        {need.kind === 'review' && <div className="flex justify-center gap-2"><IconButton icon={FileDiff} label="Read the changes" tip="Read the changes" tone="change" className="!h-11 !w-11" onClick={onChanges} />{onReview && <IconButton icon={ListChecks} label="Review these changes" tip="Review" tone="change" className="!h-11 !w-11" onClick={onReview} />}</div>}
        {dropping && <p role="alert" className="rounded-xl border border-danger/50 bg-danger/10 px-3.5 py-2.5 text-[15px] leading-[22px] text-ink-100">Dropping them undoes these changes. Are you sure?</p>}

        {need.kind === 'question' && !other && message.choices.length > 0 && (
          <ul className="space-y-2" role={need.several ? 'group' : undefined} aria-label="Answers">
            {message.choices.map((choice) => {
              const on = picks.includes(choice.label);
              return (
                <li key={choice.label}>
                  <button
                    type="button"
                    aria-pressed={on}
                    disabled={off}
                    onClick={() => setPicks(need.several ? (on ? picks.filter((pick) => pick !== choice.label) : [...picks, choice.label]) : [choice.label])}
                    className={`flex min-h-14 w-full items-center gap-3 rounded-xl border px-4 py-3 text-left disabled:opacity-50 ${on ? 'border-accent bg-accent/10' : 'border-ink-600 active:bg-ink-800'}`}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block font-semibold text-ink-100">{choice.label}</span>
                      {choice.suggested && <span className="block text-[13px] text-accent">Suggested by the agent</span>}
                      {choice.description && <span className="block text-sm leading-5 text-ink-300">{choice.description}</span>}
                    </span>
                    {on && <Check size={20} aria-hidden className="shrink-0 text-accent" />}
                  </button>
                </li>
              );
            })}
          </ul>
        )}

        {(other || (need.kind === 'question' && !message.choices.length)) ? (
          <label className="block">
            <span className="mb-1.5 block font-medium text-ink-100">{need.kind === 'approval' ? 'What should it do instead?' : 'Your answer'}</span>
            <textarea value={own} onChange={(event) => setOwn(event.target.value)} rows={4} maxLength={8_000} className="w-full rounded-xl border border-ink-600 bg-ink-950 px-3.5 py-3 text-base text-ink-100" />
          </label>
        ) : (
          need.kind !== 'interrupted' && need.runId && <button type="button" disabled={off} onClick={() => setOther(true)} className="min-h-11 text-left text-accent underline underline-offset-4 disabled:opacity-50">{need.kind === 'approval' ? 'Decline, and say what to do instead' : need.kind === 'review' ? 'Say what to change' : 'Write my own answer'}</button>
        )}

        <p className="text-sm leading-5 text-ink-400">
          {left !== null ? (left > 0 ? `Declined by itself in ${Math.floor(left / 60_000)}:${String(Math.floor((left % 60_000) / 1000)).padStart(2, '0')} if nobody answers. It goes on without it.` : 'Its time has run out.') : `Asked ${ago(need.since, now)}. ${need.kind === 'interrupted' ? '' : 'It waits for you.'}`}
        </p>
        {need.kind === 'approval' && need.runId && (
          <button type="button" disabled={off} onClick={() => void run('stop', { do: 'stop', runId: need.runId })} className="inline-flex min-h-11 items-center gap-2 text-danger disabled:opacity-50"><Square size={16} aria-hidden />Stop all the work</button>
        )}
        {!live && <p role="status" className="text-warn">No connection to your Mac. You can decide as soon as it is back.</p>}
        {error && <p role="alert" className="text-danger">{error}</p>}
      </div>
    </Dialog>
  );
}
