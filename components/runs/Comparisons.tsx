'use client';

import { useState } from 'react';
import { actOnComparison, readTryDiff, type BoardComparison, type ComparisonTry } from './runsApi';
import type { Act } from './RunList';
import { Button, State } from './ui';

function Try({ comparison, item, busy, act }: { comparison: BoardComparison; item: ComparisonTry; busy: string | null; act: Act }) {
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
    <li className="border-t border-[var(--rl-rule)] py-2">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="min-w-0 break-all text-[13px] text-[var(--rl-text)]">
          {item.model || item.providerId}
          {comparison.kept === item.index && <span className="text-[var(--rl-test)]"> · kept</span>}
        </p>
        <div className="flex items-center gap-3">
          <State state={item.state} />
          {item.state === 'done' && !comparison.discarded && (
            <Button onClick={toggle} disabled={loading} aria-expanded={diff !== null}>
              {diff ? 'Hide changes' : 'See changes'}
            </Button>
          )}
          {item.state === 'done' && !decided && item.files.length > 0 && (
            <Button primary disabled={busy === comparison.id} onClick={() => act(comparison.id, () => actOnComparison(comparison.id, { action: 'keep', try: item.index }), 'Those changes could not be applied.')}>
              Keep
            </Button>
          )}
        </div>
      </div>
      {item.state === 'done' && (
        <p className="text-[13px] text-[var(--rl-muted)] [font-variant-numeric:tabular-nums]">
          {item.files.length} files, +{added} −{removed} · {item.verified ? 'its checks passed' : 'its checks did not pass or did not run'}
        </p>
      )}
      {item.summary && <p className="mt-1 whitespace-pre-wrap text-[13px] text-[var(--rl-muted)]">{item.summary}</p>}
      {(item.error || error) && <p className="mt-1 text-[13px] text-[var(--rl-edit)]">{item.error ?? error}</p>}
      {diff && (
        <>
          <pre className="mt-2 max-h-96 overflow-auto rounded-md border border-[var(--rl-rule)] p-3 font-mono text-[12px] leading-5 text-[var(--rl-text)]">
            {diff.text.split('\n').map((line, i) => (
              <div key={i} style={line.startsWith('+') && !line.startsWith('+++') ? { background: 'var(--rl-added)' } : line.startsWith('-') && !line.startsWith('---') ? { background: 'var(--rl-removed)' } : undefined}>
                {line || ' '}
              </div>
            ))}
          </pre>
          {diff.cut && <p className="text-[13px] text-[var(--rl-edit)]">Only the first part is shown.</p>}
        </>
      )}
    </li>
  );
}

export function ComparisonItem({ comparison, busy, act }: { comparison: BoardComparison; busy: string | null; act: Act }) {
  const running = comparison.tries.some((item) => item.state === 'queued' || item.state === 'working');
  return (
    <li className="border-t border-[var(--rl-rule)] py-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-80">
          <p className="line-clamp-2 text-[14px] text-[var(--rl-text)]">{comparison.task}</p>
          <p className="text-[13px] text-[var(--rl-muted)]">
            {comparison.projectName}
            {comparison.discarded && ' · discarded'}
          </p>
        </div>
        {!comparison.discarded && (
          <Button disabled={busy === comparison.id} onClick={() => act(comparison.id, () => actOnComparison(comparison.id, { action: running ? 'stop' : 'discard' }), running ? 'It could not be stopped.' : 'The copies could not be removed.')}>
            {running ? 'Stop all' : 'Discard copies'}
          </Button>
        )}
      </div>
      <ul className="mt-2">
        {comparison.tries.map((item) => (
          <Try key={item.index} comparison={comparison} item={item} busy={busy} act={act} />
        ))}
      </ul>
    </li>
  );
}
