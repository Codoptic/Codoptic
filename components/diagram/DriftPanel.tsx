'use client';

import { useState } from 'react';
import type { DriftReport } from '@/lib/diagram-drift/checkDrift';
import { applyDriftUpdates } from '@/lib/diagram-drift/applyDrift';
import { useDiagramStore } from '@/lib/state/store';

const VIA_TEXT = { git: 'by git history', content: 'by similar content', name: 'by file name' } as const;

function Section({ title, count, children }: { title: string; count: number; children: React.ReactNode }) {
  if (count === 0) return null;
  return (
    <section className="space-y-1">
      <h3 className="text-[13px] font-medium text-ink-100">
        {title} ({count})
      </h3>
      <ul className="space-y-1 text-[13px] text-ink-300">{children}</ul>
    </section>
  );
}

/** Lists what changed between the saved diagram and the code, and applies the deterministic updates in one undoable edit. */
export function DriftPanel() {
  const dsl = useDiagramStore((s) => s.dslText);
  const source = useDiagramStore((s) => s.generatedProjects.find((p) => p.id === s.activeProjectId)?.source ?? null);
  const setDsl = useDiagramStore((s) => s.setDsl);
  const setFocusPrompt = useDiagramStore((s) => s.setFocusPrompt);
  const [report, setReport] = useState<DriftReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const check = async () => {
    if (!source) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch('/api/diagram-drift', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rootPath: source.root, dsl, commit: source.commit }),
      });
      const body = (await res.json().catch(() => ({}))) as DriftReport & { error?: string };
      if (!res.ok) throw new Error(body.error ?? 'The check could not run.');
      setReport(body);
    } catch (err) {
      setReport(null);
      setError(err instanceof Error ? err.message : 'The check could not run.');
    } finally {
      setBusy(false);
    }
  };

  const apply = () => {
    if (!report) return;
    const next = applyDriftUpdates(dsl, report.updates);
    setDsl(next);
    setNotice(`Updated ${report.updates.length} ${report.updates.length === 1 ? 'node' : 'nodes'}. Undo restores the previous diagram.`);
    setReport(null);
  };

  const prepare = () => {
    if (!report?.preparedRequest) return;
    setFocusPrompt(report.preparedRequest);
    setNotice('Saved as the focus for the diagram agent. It is not run until you generate.');
  };

  if (!source) {
    return (
      <div className="space-y-2 p-4 text-[13px] text-ink-300">
        <p>This diagram was not generated from a repository, so there is nothing to check it against.</p>
      </div>
    );
  }

  const changed = report ? report.moved.length + report.missing.length + report.lines.length : 0;

  return (
    <div className="space-y-3 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={check}
          disabled={busy}
          className="h-8 rounded-md border border-ink-700 bg-ink-900 px-3 text-[13px] text-ink-100 hover:border-accent disabled:opacity-60"
        >
          {busy ? 'Checking…' : 'Check against code'}
        </button>
        {report && report.updates.length > 0 && (
          <button
            type="button"
            onClick={apply}
            className="h-8 rounded-md border border-accent bg-ink-900 px-3 text-[13px] text-ink-100"
          >
            Update diagram ({report.updates.length})
          </button>
        )}
        {report?.preparedRequest && (
          <button
            type="button"
            onClick={prepare}
            className="h-8 rounded-md border border-ink-700 bg-ink-900 px-3 text-[13px] text-ink-100 hover:border-accent"
          >
            Prepare request for new modules
          </button>
        )}
      </div>

      {error && <p role="alert" className="text-[13px] text-ink-100">{error}</p>}
      {notice && <p role="status" className="text-[13px] text-ink-300">{notice}</p>}

      {report && (
        <div className="space-y-3">
          <p className="text-[13px] text-ink-300">
            {report.checked} linked {report.checked === 1 ? 'node' : 'nodes'}: {report.unchanged} unchanged, {changed} need attention
            {report.newModules.length ? `, ${report.newModules.length} new code ${report.newModules.length === 1 ? 'module' : 'modules'} not covered` : ''}.
            {!report.isGit && ' This folder is not a git repository, so moved files are matched by name only.'}
          </p>
          {report.checked === 0 && <p className="text-[13px] text-ink-300">No node in this diagram names a source yet.</p>}
          <Section title="Missing from the code" count={report.missing.length}>
            {report.missing.map((item) => (
              <li key={`missing-${item.nodeName}`}>
                <span className="text-ink-100">{item.nodeName}</span>: {item.source}. An update marks it as removed.
              </li>
            ))}
          </Section>
          <Section title="Moved" count={report.moved.length}>
            {report.moved.map((item) => (
              <li key={`moved-${item.nodeName}`}>
                <span className="text-ink-100">{item.nodeName}</span>: {item.path} to {item.to} ({VIA_TEXT[item.via]}).
              </li>
            ))}
          </Section>
          <Section title="Line no longer matches" count={report.lines.length}>
            {report.lines.map((item) => (
              <li key={`line-${item.nodeName}`}>
                <span className="text-ink-100">{item.nodeName}</span>: line {item.line} of {item.path} no longer names it.{' '}
                {item.suggestedLine ? `Suggested line ${item.suggestedLine}.` : 'No matching line was found.'}
              </li>
            ))}
          </Section>
          <Section title="Invalid sources" count={report.invalid.length}>
            {report.invalid.map((item) => (
              <li key={`invalid-${item.nodeName}`}>
                <span className="text-ink-100">{item.nodeName}</span>: {item.reason}
              </li>
            ))}
          </Section>
          <Section title="New modules not in the diagram" count={report.newModules.length}>
            {report.newModules.map((item) => (
              <li key={`new-${item.path}`} className="font-mono text-[13px]">
                {item.path}
              </li>
            ))}
          </Section>
        </div>
      )}
    </div>
  );
}
