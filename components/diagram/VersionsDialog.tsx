'use client';

import { useCallback, useEffect, useId, useState } from 'react';
import { ProjectDialogShell } from './ProjectDialogShell';
import { formatSavedAt } from './ProjectDialog';
import { currentSnapshot, openSnapshot, type DiagramSnapshot } from '@/lib/state/projectSnapshot';
import { compareDiagramDsl, type ChangedItem, type DiagramComparison, type ElementSummary } from '@/lib/state/diagramVersions';
import { readVersions, saveVersion, VERSION_LABEL_MAX, type DiagramVersion } from '@/lib/state/versionStore';

export interface VersionsDialogProps {
  open: boolean;
  onClose: () => void;
  projectName: string;
  onStatus: (message: string, tone: 'info' | 'error') => void;
}

const CURRENT = 'current';

interface Comparison {
  fromLabel: string;
  toLabel: string;
  result: DiagramComparison;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : 'Something went wrong. Try again.';
}

function ItemList({ title, items, tone }: { title: string; items: ElementSummary[]; tone: 'added' | 'removed' }) {
  if (items.length === 0) return null;
  const sign = tone === 'added' ? '+' : '−';
  const colour = tone === 'added' ? 'text-accent' : 'text-accent-warm';
  return (
    <div>
      <p className="text-[13px] text-ink-300">
        {title} {tone === 'added' ? 'added' : 'removed'} ({items.length})
      </p>
      <ul className="mt-1 space-y-0.5">
        {items.map((item) => (
          <li key={`${tone}-${item.name}-${item.detail}`} className={`text-[13px] ${colour}`}>
            <span aria-hidden="true">{sign} </span>
            {item.detail}
          </li>
        ))}
      </ul>
    </div>
  );
}

function ChangedList({ title, items }: { title: string; items: ChangedItem[] }) {
  if (items.length === 0) return null;
  return (
    <div>
      <p className="text-[13px] text-ink-300">
        {title} changed ({items.length})
      </p>
      <ul className="mt-1 space-y-1">
        {items.map((item) => (
          <li key={item.name} className="text-[13px] text-accent-cool">
            <span className="text-ink-100">{item.name}</span>
            <ul className="ml-4 list-disc text-ink-300">
              {item.changes.map((c) => (
                <li key={c.field}>
                  {c.field}: {c.before} → {c.after}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ComparisonView({ comparison }: { comparison: Comparison }) {
  const r = comparison.result;
  const sections: Array<{ title: string; diff: DiagramComparison['nodes'] }> = [
    { title: 'Nodes', diff: r.nodes },
    { title: 'Groups', diff: r.groups },
    { title: 'Edges', diff: r.edges },
  ];
  return (
    <section aria-label="Comparison result" className="mt-4 space-y-4 rounded-lg border border-accent/15 p-3">
      <p className="text-[13px] text-ink-200">
        Comparing <span className="text-ink-100">{comparison.fromLabel}</span> with <span className="text-ink-100">{comparison.toLabel}</span>
        {' '}(from → to).
      </p>
      {!r.hasChanges ? <p className="text-[13px] text-ink-300">No differences in nodes, groups, edges or text.</p> : null}
      {sections.map(({ title, diff }) => (
        <div key={title} className="space-y-2">
          <ItemList title={title} items={diff.added} tone="added" />
          <ItemList title={title} items={diff.removed} tone="removed" />
          <ChangedList title={title} items={diff.changed} />
        </div>
      ))}
      <div>
        <p className="text-[13px] text-ink-300">Diagram text</p>
        {r.textDiff.every((line) => line.kind === 'same') ? (
          <p className="text-[13px] text-ink-400">The diagram text is the same.</p>
        ) : (
          <pre aria-label="Diagram text differences" className="mt-1 max-h-64 overflow-auto rounded-md border border-accent/15 bg-ink-850 p-2 font-mono text-[13px] leading-relaxed">
            {r.textDiff.map((line, i) => (
              <span
                key={i}
                className={`block whitespace-pre ${line.kind === 'added' ? 'text-accent' : line.kind === 'removed' ? 'text-accent-warm' : 'text-ink-400'}`}
              >
                {line.kind === 'added' ? '+ ' : line.kind === 'removed' ? '- ' : '  '}
                {line.text}
              </span>
            ))}
          </pre>
        )}
      </div>
    </section>
  );
}

export function VersionsDialog({ open, onClose, projectName, onStatus }: VersionsDialogProps) {
  return (
    <ProjectDialogShell open={open} onClose={onClose} title="Versions" description={`Project: ${projectName}`} wide>
      <VersionsContent onClose={onClose} projectName={projectName} onStatus={onStatus} />
    </ProjectDialogShell>
  );
}

/** Mounted only while the dialog is open, so each opening starts with a clear form and no old comparison. */
function VersionsContent({ onClose, projectName, onStatus }: Omit<VersionsDialogProps, 'open'>) {
  const [versions, setVersions] = useState<DiagramVersion[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [damaged, setDamaged] = useState(0);
  const [label, setLabel] = useState('');
  const [labelError, setLabelError] = useState<string | null>(null);
  const [fromChoice, setFromChoice] = useState('');
  const [toChoice, setToChoice] = useState(CURRENT);
  const [comparison, setComparison] = useState<Comparison | null>(null);
  const [pendingRestore, setPendingRestore] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const labelId = useId();
  const fromSelectId = useId();
  const toSelectId = useId();

  const refresh = useCallback(async () => {
    try {
      const { versions: rows, damaged: bad } = await readVersions(projectName);
      setListError(null);
      setDamaged(bad);
      setVersions(rows);
    } catch (err) {
      setVersions([]);
      setListError(`The versions could not be read. ${errorText(err)}`);
    }
  }, [projectName]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // A choice that no longer exists (for example after a restore) falls back to the current diagram.
  const known = (id: string) => id === CURRENT || (versions?.some((v) => v.id === id) ?? false);
  // Until one is picked, compare the newest saved version with what is on screen.
  const fromId = known(fromChoice) ? fromChoice : (versions?.[0]?.id ?? CURRENT);
  const toId = known(toChoice) ? toChoice : CURRENT;

  const nameVersion = async () => {
    const trimmed = label.trim();
    const problem = !trimmed
      ? 'Enter a name for the version.'
      : trimmed.length > VERSION_LABEL_MAX
        ? `Keep the name to ${VERSION_LABEL_MAX} characters or fewer.`
        : null;
    if (problem) {
      setLabelError(problem);
      return;
    }
    setBusy(true);
    try {
      await saveVersion({ projectName, label: label.trim(), ...currentSnapshot() });
      setLabel('');
      setLabelError(null);
      onStatus(`Saved the version "${label.trim()}".`, 'info');
      await refresh();
    } catch (err) {
      onStatus(`The version could not be saved. ${errorText(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const restore = async (version: DiagramVersion) => {
    setBusy(true);
    try {
      // The current state is kept as a version first, so a restore never loses work.
      const safetyLabel = `Before restoring "${version.label}"`.slice(0, VERSION_LABEL_MAX);
      await saveVersion({ projectName, label: safetyLabel, ...currentSnapshot() });
      const snapshot: DiagramSnapshot = { dsl: version.dsl, overrides: version.overrides, diagramType: version.diagramType };
      // Same as opening another diagram: a generated project that is open is left first, so the old text does not land in it.
      openSnapshot(snapshot);
      setPendingRestore(null);
      onStatus(`Restored "${version.label}". The state before the restore is saved as a version.`, 'info');
      onClose();
    } catch (err) {
      onStatus(`The version could not be restored. ${errorText(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const resolve = (id: string): { label: string; snapshot: DiagramSnapshot } | null => {
    if (id === CURRENT) return { label: 'current diagram', snapshot: currentSnapshot() };
    const version = versions?.find((v) => v.id === id);
    return version ? { label: `"${version.label}"`, snapshot: version } : null;
  };

  const compare = () => {
    const from = resolve(fromId);
    const to = resolve(toId);
    if (!from || !to) {
      onStatus('Choose two versions to compare.', 'error');
      return;
    }
    setComparison({ fromLabel: from.label, toLabel: to.label, result: compareDiagramDsl(from.snapshot.dsl, to.snapshot.dsl) });
  };

  const options = [{ id: CURRENT, label: 'Current diagram' }, ...(versions ?? []).map((v) => ({ id: v.id, label: `${v.label} (${formatSavedAt(v.createdAt)})` }))];

  return (
    <>
      <section aria-labelledby={`${labelId}-save`} className="space-y-3">
        <h3 id={`${labelId}-save`} className="text-[13px] font-medium text-ink-200">
          Save a named version
        </h3>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <label htmlFor={labelId} className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="text-[13px] text-ink-300">Version name</span>
            <input
              id={labelId}
              value={label}
              maxLength={VERSION_LABEL_MAX + 20}
              onChange={(e) => {
                setLabel(e.target.value);
                setLabelError(null);
              }}
              aria-invalid={labelError ? true : undefined}
              placeholder="For example, Before the payments change"
              className="ui-target h-9 rounded-md border border-accent/20 bg-ink-850 px-3 text-[13px] text-ink-100 placeholder:text-ink-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
            />
          </label>
          <button
            type="button"
            onClick={nameVersion}
            disabled={busy}
            className="ui-target inline-flex h-9 items-center rounded-full border border-accent/45 bg-accent/15 px-4 text-[13px] font-medium text-accent hover:bg-accent/20 disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
          >
            Save version
          </button>
        </div>
        {labelError ? (
          <p role="alert" className="text-[13px] text-accent-warm">
            {labelError}
          </p>
        ) : null}
      </section>

      <section aria-label="Saved versions" className="mt-6 space-y-3">
        <h3 className="text-[13px] font-medium text-ink-200">Saved versions</h3>
        {versions === null ? <p className="text-[13px] text-ink-400">Loading versions...</p> : null}
        {listError ? (
          <p role="alert" className="text-[13px] text-accent-warm">
            {listError}
          </p>
        ) : null}
        {damaged > 0 ? (
          <p role="status" className="text-[13px] text-ink-400">
            {damaged === 1 ? 'One saved version could not be read, so it is not listed.' : `${damaged} saved versions could not be read, so they are not listed.`}
          </p>
        ) : null}
        {versions && versions.length === 0 && !listError ? (
          <p className="text-[13px] text-ink-400">No versions yet. Save a named version to keep a copy you can compare or restore.</p>
        ) : null}
        {versions && versions.length > 0 ? (
          <ul className="divide-y divide-accent/10 rounded-lg border border-accent/15">
            {versions.map((version) => (
              <li key={version.id} className="flex flex-col gap-2 px-3 py-2 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="truncate text-[13px] text-ink-100" title={version.label}>
                    {version.label}
                  </p>
                  <p className="text-[13px] text-ink-400">Saved {formatSavedAt(version.createdAt)}</p>
                </div>
                {pendingRestore === version.id ? (
                  <div className="flex flex-wrap items-center gap-2" role="group" aria-label={`Confirm restore of ${version.label}`}>
                    <span className="text-[13px] text-ink-200">Restore this version? The current diagram is saved first.</span>
                    <button
                      type="button"
                      onClick={() => setPendingRestore(null)}
                      disabled={busy}
                      className="ui-target inline-flex h-9 items-center rounded-full border border-accent/15 bg-ink-850 px-3 text-[13px] text-ink-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => restore(version)}
                      disabled={busy}
                      className="ui-target inline-flex h-9 items-center rounded-full border border-accent/45 bg-accent/15 px-3 text-[13px] font-medium text-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
                    >
                      Restore
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setPendingRestore(version.id)}
                    disabled={busy}
                    aria-label={`Restore ${version.label}`}
                    className="ui-target inline-flex h-9 items-center rounded-full border border-accent/30 bg-accent/10 px-3 text-[13px] text-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
                  >
                    Restore
                  </button>
                )}
              </li>
            ))}
          </ul>
        ) : null}
      </section>

      {versions && versions.length > 0 ? (
        <section aria-labelledby={`${labelId}-compare`} className="mt-6 space-y-3">
          <h3 id={`${labelId}-compare`} className="text-[13px] font-medium text-ink-200">
            Compare
          </h3>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <label htmlFor={fromSelectId} className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="text-[13px] text-ink-300">From</span>
              <select
                id={fromSelectId}
                value={fromId}
                onChange={(e) => setFromChoice(e.target.value)}
                className="ui-target h-9 rounded-md border border-accent/20 bg-ink-850 px-2 text-[13px] text-ink-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
              >
                {options.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
            <label htmlFor={toSelectId} className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="text-[13px] text-ink-300">To</span>
              <select
                id={toSelectId}
                value={toId}
                onChange={(e) => setToChoice(e.target.value)}
                className="ui-target h-9 rounded-md border border-accent/20 bg-ink-850 px-2 text-[13px] text-ink-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
              >
                {options.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              onClick={compare}
              className="ui-target inline-flex h-9 items-center rounded-full border border-accent/15 bg-ink-850 px-4 text-[13px] text-ink-200 hover:border-accent/45 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
            >
              Compare
            </button>
          </div>
          {comparison ? <ComparisonView comparison={comparison} /> : null}
        </section>
      ) : null}
    </>
  );
}
