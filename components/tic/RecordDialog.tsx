'use client';

import { Square, Trash2 } from 'lucide-react';
import { useId, useState } from 'react';
import { Button, Dialog, IconButton } from '@/components/ui';
import { field } from '@/components/ui/Field';
import type { SkillDraftView, TicReply } from '@/lib/tic/api';
import { RECORDED_STEPS_MAX } from '@/lib/browser-bridge/recordRules';
import type { RecordingView, SharedTab } from '@/lib/tic/skillRecording';
import type { TicProfile } from '@/lib/tic/types';
import type { Act } from './shared';

const LINE_MAX = 300;
const LINES_MAX = 60;

/** Why a recording stopped, in the person's words. */
const WHY: Record<string, string> = {
  asked: 'You stopped the recording.',
  timeout: 'It stopped after 10 minutes.',
  closed: 'The tab closed, so the recording stopped.',
  bridge: 'Codoptic lost its connection to the browser, so the recording stopped.',
  full: `It stopped at ${RECORDED_STEPS_MAX} steps.`,
  written: 'Write the steps. Nothing is kept until you tap Keep.',
};

interface EditLine { key: string; text: string; varies: boolean }

export interface RecordDialogProps {
  tic: TicProfile;
  /** The screen's view of the recording. */
  recording: RecordingView | null;
  act: Act;
  /** The checked steps, drafted: the screen opens the Keep dialog with them. */
  onDraft: (draft: SkillDraftView) => void;
  onClose: () => void;
}

/**
 * "Show Tic how": says what is recorded and what is not, watches one tab the person picks, then lets them check the steps
 * before Tic drafts the how-to. Nothing is kept here; only Keep in the screen that follows saves it.
 */
export function RecordDialog({ tic, recording, act, onDraft, onClose }: RecordDialogProps) {
  const ids = useId();
  const [seen, setSeen] = useState<RecordingView | null | undefined>(undefined);
  const [tabs, setTabs] = useState<SharedTab[] | null>(null);
  const [tab, setTab] = useState<number | null>(null);
  const [problem, setProblem] = useState<{ message: string; code?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [edit, setEdit] = useState<EditLine[]>([]);
  const [heard, setHeard] = useState(recording);
  const [reviewed, setReviewed] = useState<RecordingView | null>(null);
  const current = seen !== undefined ? seen : recording;

  // A newer view from the screen replaces what this dialog last heard, so the two never disagree for long.
  if (heard !== recording) {
    setHeard(recording);
    setSeen(undefined);
  }
  // Each new review starts from the steps as recorded, so the person's edits are never lost to a refresh of the same review.
  if (current?.state === 'review' && current !== reviewed) {
    setReviewed(current);
    setEdit(current.lines.map((line) => ({ key: line.id, text: line.text, varies: line.varies })));
  }

  const apply = (reply: TicReply) => {
    if (reply.ok) {
      setProblem(null);
      setTabs(null);
      setSeen(reply.recording ?? null);
      return true;
    }
    setProblem({ message: reply.error, code: reply.code });
    if (reply.code === 'choose' && reply.tabs) setTabs(reply.tabs);
    return false;
  };

  const run = async (action: Parameters<Act>[0]) => {
    setBusy(true);
    const reply = await act(action);
    setBusy(false);
    return reply;
  };

  const start = async () => {
    const reply = await run({ do: 'record.start', tic: tic.id, ...(tab !== null ? { tab } : {}) });
    apply(reply);
  };
  const stop = async () => apply(await run({ do: 'record.stop', tic: tic.id }));
  const writeIt = async () => apply(await run({ do: 'record.write', tic: tic.id }));
  const discard = async () => {
    const reply = await run({ do: 'record.cancel', tic: tic.id });
    if (reply.ok) onClose();
    else setProblem({ message: reply.error });
  };
  const makeHowTo = async () => {
    const lines = edit.map((line) => ({ text: line.text.trim(), varies: line.varies })).filter((line) => line.text !== '');
    const reply = await run({ do: 'record.draft', tic: tic.id, lines });
    if (reply.ok && reply.draft) {
      onDraft({ ...reply.draft, ...(reply.note ? { note: reply.note } : {}) });
      return;
    }
    if (!reply.ok) setProblem({ message: reply.error, code: reply.code });
  };

  const error = problem && (
    <div role="alert" className="space-y-2">
      <p className="text-[15px] leading-6 text-danger">{problem.message}</p>
      {(problem.code === 'phone' || problem.code === 'unsupported') && (
        <Button className="min-h-11" disabled={busy} onClick={() => void writeIt()}>Write the steps yourself</Button>
      )}
    </div>
  );

  if (current?.state === 'recording') {
    const until = new Date(current.untilAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    return (
      <Dialog title="Tic is watching" description={`${current.host} in ${current.browser}`} onClose={onClose} width={560}>
        <div className="space-y-4">
          <p className="text-[15px] leading-6 text-ink-200" role="status">Do the task once in this tab. Tic records each step as you go.</p>
          <p className="text-[14px] leading-5 text-ink-300">Steps so far: {current.count}. It stops by itself at {until}.</p>
          <div className="flex justify-end">
            <Button tone="stop" filled className="min-h-11" busy={busy} disabled={busy} onClick={() => void stop()}>
              <Square size={14} aria-hidden className="mr-1" />Stop
            </Button>
          </div>
        </div>
      </Dialog>
    );
  }

  if (current?.state === 'review') {
    const kept = edit.filter((line) => line.text.trim() !== '').length;
    const reason = WHY[current.why];
    return (
      <Dialog title="Check the steps" description={reason ?? 'Check the steps, then make the how-to.'} onClose={onClose} width={600}>
        <div className="space-y-4">
          <p className="text-[14px] leading-5 text-ink-300">Change any step, remove the ones you do not need, and mark a value that changes each time, such as a name. Nothing is kept until you tap Keep.</p>
          {edit.length === 0 && <p className="text-[15px] text-ink-300">There are no steps yet. Add one below.</p>}
          <ol aria-label="Steps" className="space-y-3">
            {edit.map((line, index) => (
              <li key={line.key} className="flex items-start gap-2">
                <span aria-hidden className="w-6 shrink-0 pt-2.5 text-right text-[15px] text-ink-400">{index + 1}.</span>
                <div className="min-w-0 flex-1 space-y-1">
                  <input
                    id={`${ids}-step-${line.key}`}
                    aria-label={`Step ${index + 1}`}
                    value={line.text}
                    maxLength={LINE_MAX}
                    onChange={(event) => setEdit(edit.map((item) => (item.key === line.key ? { ...item, text: event.target.value } : item)))}
                    className={`${field} block min-h-11 w-full`}
                  />
                  <label className="flex min-h-11 items-center gap-2 text-[14px] text-ink-300">
                    <input type="checkbox" checked={line.varies} onChange={(event) => setEdit(edit.map((item) => (item.key === line.key ? { ...item, varies: event.target.checked } : item)))} className="h-4 w-4" />
                    A value that changes each time
                  </label>
                </div>
                <IconButton icon={Trash2} label={`Remove step ${index + 1}`} tip="Remove" tone="stop" className="!h-11 !w-11 shrink-0" disabled={busy} onClick={() => setEdit(edit.filter((item) => item.key !== line.key))} />
              </li>
            ))}
          </ol>
          {edit.length < LINES_MAX && (
            <Button className="min-h-11" disabled={busy} onClick={() => setEdit([...edit, { key: `${ids}-new-${edit.length}-${Date.now()}`, text: '', varies: false }])}>Add a step</Button>
          )}
          {error}
          <div className="flex flex-wrap justify-end gap-2 border-t border-ink-700 pt-3">
            <Button className="min-h-11" disabled={busy} onClick={() => void discard()}>Discard</Button>
            <Button tone="good" filled className="min-h-11" busy={busy} disabled={busy || kept === 0} onClick={() => void makeHowTo()}>Make the how-to</Button>
          </div>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog title="Show Tic how" description={`Do a task once while Tic watches, then keep it as a how-to for ${tic.name}.`} onClose={onClose} width={560}>
      <div className="space-y-4">
        <ul className="list-disc space-y-1.5 pl-5 text-[15px] leading-6 text-ink-200">
          <li>Tic watches one tab you choose, while you do the task once.</li>
          <li>It keeps the page address without anything after a question mark, what you click or choose, and which fields you fill in, by their label.</li>
          <li>It never keeps what you type, passwords, card or one-time codes, hidden fields, page text or pictures.</li>
          <li>It stops after 10 minutes, when the tab closes, or when you press Stop. Nothing is kept until you tap Keep.</li>
        </ul>
        {tabs && (
          <fieldset className="space-y-2">
            <legend className="mb-1 text-[15px] text-ink-200">Which tab should Tic watch?</legend>
            {tabs.map((item) => (
              <label key={item.tabId} className="flex min-h-11 items-center gap-2 text-[15px] text-ink-100">
                <input type="radio" name={`${ids}-tab`} checked={tab === item.tabId} onChange={() => setTab(item.tabId)} className="h-4 w-4" />
                {item.host || 'A shared tab'}
              </label>
            ))}
          </fieldset>
        )}
        {error}
        <div className="flex flex-wrap justify-end gap-2">
          <Button className="min-h-11" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button tone="good" filled className="min-h-11" busy={busy} disabled={busy || (tabs !== null && tab === null)} onClick={() => void start()}>Start</Button>
        </div>
      </div>
    </Dialog>
  );
}
