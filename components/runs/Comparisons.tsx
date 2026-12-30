'use client';

import { useEffect, useState } from 'react';
import { FileDiff, GitCompare, Square, Trash2, Check } from 'lucide-react';
import { MarkdownRenderer } from '@/components/markdown/MarkdownRenderer';
import { Button, Dialog, IconButton } from '@/components/ui';
import { SLOW_REPLY_MS } from '@/components/code-space/workspace/runStatus';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { actOnComparison, readTryDiff, type BoardComparison, type ComparisonTry, type ProjectChoice } from './runsApi';
import type { Act } from './RunList';
import { CompareForm } from './StartForms';
import { StateLabel } from './RunState';
import { LoadingRows, StatePanel, TabToolbar } from './StatePanel';
import { comparisonNeedsDecision, fileCount, when } from './runsView';

/** Added and removed lines in a diff, with a tint and the sign, so the change reads without colour. */
function DiffView({ text, cut }: { text: string; cut: boolean }) {
  return (
    <>
      <pre className="mt-2 max-h-96 overflow-auto rounded-md border border-ink-700 bg-ink-950 p-3 font-mono text-[13px] leading-5 text-ink-200">
        {text.split('\n').map((line, i) => {
          const added = line.startsWith('+') && !line.startsWith('+++');
          const removed = line.startsWith('-') && !line.startsWith('---');
          return (
            <div key={i} className={added ? 'bg-accent-cool/15' : removed ? 'bg-danger/15' : undefined}>
              {line || ' '}
            </div>
          );
        })}
      </pre>
      {cut && <p className="mt-1 text-[13px] text-warn">Only the first part is shown.</p>}
    </>
  );
}

function Try({ comparison, item, busy, act, onKeep }: { comparison: BoardComparison; item: ComparisonTry; busy: string | null; act: Act; onKeep: (item: ComparisonTry) => void }) {
  const [diff, setDiff] = useState<{ text: string; cut: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const added = item.files.reduce((sum, file) => sum + file.added, 0);
  const removed = item.files.reduce((sum, file) => sum + file.removed, 0);
  const decided = comparison.kept !== undefined || comparison.discarded;

  const toggle = async () => {
    if (diff) return setDiff(null);
    setLoading(true);
    setError(null);
    const read = await readTryDiff(comparison.id, item.index);
    setLoading(false);
    if (read.ok) setDiff({ text: read.value.diff, cut: read.value.cut });
    else setError(read.error);
  };

  return (
    <li className="border-t border-ink-700 py-2">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <StateLabel state={item.state} />
          <p className="min-w-0 break-all text-[13px] text-ink-200">
            {item.model || item.providerId}
            {comparison.kept === item.index && <span className="font-medium text-accent-cool"> · kept</span>}
          </p>
        </div>
        <div className="flex items-center gap-1">
          {item.state === 'done' && !comparison.discarded && (
            <IconButton icon={FileDiff} label={diff ? 'Hide changes' : 'See changes'} tip={diff ? 'Hide the changes' : 'See this copy’s changes'} pressed={diff !== null} disabled={loading} onClick={toggle} />
          )}
          {item.state === 'done' && !decided && item.files.length > 0 && (
            <Button tone="good" filled disabled={busy === comparison.id} onClick={() => onKeep(item)}>
              <Check size={16} aria-hidden /> Keep
            </Button>
          )}
          {item.state === 'done' && comparison.kept !== undefined && comparison.kept !== item.index && !comparison.discarded && item.files.length > 0 && (
            <Button disabled={busy === comparison.id} onClick={() => act(comparison.id, () => actOnComparison(comparison.id, { action: 'switch', try: item.index }), 'That result could not be put in place. Your files are as they were.')}>
              Use this one
            </Button>
          )}
        </div>
      </div>
      {item.state === 'done' && (
        <p className="mt-0.5 text-[13px] text-ink-400 tabular-nums">
          {fileCount(item.files.length)}, +{added} −{removed} · {item.verified ? 'its checks passed' : 'its checks did not pass or did not run'}
        </p>
      )}
      {item.summary && <MarkdownRenderer markdown={item.summary} className="mt-1 text-ink-400" contentClassName="text-[13px] leading-5" />}
      {(item.error || error) && <p className="mt-1 text-[13px] text-danger">{item.error ?? error}</p>}
      {diff && <DiffView text={diff.text} cut={diff.cut} />}
    </li>
  );
}

export function ComparisonItem({ comparison, busy, act }: { comparison: BoardComparison; busy: string | null; act: Act }) {
  const running = comparison.tries.some((item) => item.state === 'queued' || item.state === 'working');
  const progress = comparison.tries.map((item) => `${item.state}:${item.files.length}:${item.summary?.length ?? 0}`).join('|');
  const [takingAWhile, setTakingAWhile] = useState(false);
  useEffect(() => {
    setTakingAWhile(false);
    if (!running) return;
    const timer = setTimeout(() => setTakingAWhile(true), SLOW_REPLY_MS);
    return () => clearTimeout(timer);
  }, [running, progress]);
  const [keeping, setKeeping] = useState<ComparisonTry | null>(null);
  const [discarding, setDiscarding] = useState(false);
  const kept = keeping ? `${keeping.model || keeping.providerId}` : '';
  const keptLines = keeping ? keeping.files.reduce((sum, file) => sum + file.added + file.removed, 0) : 0;
  return (
    <li className="border-t border-ink-700 py-3">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <StateLabel state={comparison.discarded ? 'stopped' : running ? 'working' : comparisonNeedsDecision(comparison) ? 'ready' : 'done'} />
            <p className="line-clamp-2 min-w-0 text-sm text-ink-100">{comparison.task}</p>
          </div>
          <p className="mt-0.5 text-[13px] text-ink-400">
            {comparison.projectName} · started {when(comparison.createdAt)}
            {comparison.choose === 'auto' && ' · automatic'}
            {comparison.discarded && ' · copies discarded'}
          </p>
          {comparison.choice && (
            <p role="status" className="mt-1 text-[13px] leading-5 text-ink-200">
              {comparison.choice.keepProblem ? `Not kept by itself: ${comparison.choice.keepProblem}` : comparison.choice.reason}
              {comparison.choice.keptBy === 'automatic' && comparison.kept !== undefined && ' Kept automatically; use another try to switch.'}
            </p>
          )}
          {running && takingAWhile && <p role="status" className="mt-1 text-[13px] text-ink-400">The model is taking a while. You can stop it.</p>}
        </div>
        {!comparison.discarded &&
          (running ? (
            <IconButton icon={Square} label="Stop all copies" tip="Stop all copies" tone="stop" disabled={busy === comparison.id} onClick={() => act(comparison.id, () => actOnComparison(comparison.id, { action: 'stop' }), 'It could not be stopped.')} />
          ) : (
            <IconButton icon={Trash2} label="Discard copies" tip="Discard the copies" tone="stop" disabled={busy === comparison.id} onClick={() => setDiscarding(true)} />
          ))}
      </div>
      <ul className="mt-2">
        {comparison.tries.map((item) => (
          <Try key={item.index} comparison={comparison} item={item} busy={busy} act={act} onKeep={setKeeping} />
        ))}
      </ul>
      <ConfirmDialog
        open={keeping !== null}
        title="Keep these changes?"
        confirmLabel="Keep changes"
        tone="good"
        message={`Applies ${keeping?.files.length ?? 0} ${keeping?.files.length === 1 ? 'file' : 'files'} from ${kept} to ${comparison.projectName} (+${keptLines} lines changed). Your files change only when you confirm. The other copies stay until you discard them.`}
        onCancel={() => setKeeping(null)}
        onConfirm={() => {
          const item = keeping;
          setKeeping(null);
          if (item) act(comparison.id, () => actOnComparison(comparison.id, { action: 'keep', try: item.index }), 'Those changes could not be applied.');
        }}
      />
      <ConfirmDialog
        open={discarding}
        title="Discard the copies?"
        confirmLabel="Discard copies"
        message={`Removes the ${comparison.tries.length} copies made for “${comparison.task}”. Unfinished work is saved to a branch first. Your project files are not changed.`}
        onCancel={() => setDiscarding(false)}
        onConfirm={() => {
          setDiscarding(false);
          act(comparison.id, () => actOnComparison(comparison.id, { action: 'discard' }), 'The copies could not be removed.');
        }}
      />
    </li>
  );
}

/** The Comparisons tab: one task run by several models, each on its own copy, until you keep one result. */
export function ComparisonsPanel({ comparisons, loading, projects, busy, act, onStarted }: { comparisons: BoardComparison[] | null; loading: boolean; projects: ProjectChoice[]; busy: string | null; act: Act; onStarted: () => void }) {
  const [adding, setAdding] = useState(false);
  return (
    <section aria-label="Model comparisons" className="space-y-3">
      <TabToolbar
        text="Each model works on its own copy of the last commit. Keep one result to apply it to your files; the others stay until you discard them."
        action={<Button tone="go" filled disabled={projects.length === 0} onClick={() => setAdding(true)}>Compare models</Button>}
      />
      {projects.length === 0 && <p className="text-[13px] text-ink-400">Open a project in Code Space first, then you can compare models on it.</p>}
      {adding && (
        <Dialog title="Compare models" width={600} onClose={() => setAdding(false)}>
          <CompareForm projects={projects} onStarted={() => { setAdding(false); onStarted(); }} />
        </Dialog>
      )}
      {loading && !comparisons ? (
        <LoadingRows label="Loading comparisons" rows={2} />
      ) : !comparisons?.length ? (
        <StatePanel Icon={GitCompare} title="No comparisons yet">Start one with Compare models.</StatePanel>
      ) : (
        <ul>{comparisons.map((comparison) => <ComparisonItem key={comparison.id} comparison={comparison} busy={busy} act={act} />)}</ul>
      )}
    </section>
  );
}
