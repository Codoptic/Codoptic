'use client';

import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui';
import { STAGES, type DeliveryLine } from '@/lib/code-space/runtime/delivery/view';
import type { ProjectChoice } from './runsApi';
import { openDelivery, readDelivery, saveDelivery, startFixDelivery, type DeliveryProjectView } from './deliveryApi';

const RELOAD_MS = 30_000;

const ACTION_WORDS: Record<DeliveryLine['action'], string> = {
  open_review: 'Open for review',
  open_draft: 'Open as draft',
  retry: 'Add the label again to retry',
  start_fix: 'Start a fix',
  retry_fix: 'Try the fix again',
  none: '',
};

/**
 * "Start work from issues": one switch per project, and one line per issue moving through Issue, Working, Pull request,
 * Merged and Healthy. Needs-you lines come first. Works at phone width (the stages wrap).
 */
export function DeliveryBoard({ projects }: { projects: ProjectChoice[] }) {
  const [views, setViews] = useState<DeliveryProjectView[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const outcome = await readDelivery();
    if (outcome.ok) {
      setViews(outcome.value);
      setError(null);
    } else setError(outcome.error);
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), RELOAD_MS);
    return () => clearInterval(timer);
  }, [load]);

  const change = async (project: ProjectChoice, patch: Parameters<typeof saveDelivery>[2]) => {
    setBusy(true);
    const outcome = await saveDelivery(project.rootPath, project.name, patch);
    setBusy(false);
    if (!outcome.ok) setError(outcome.error);
    await load();
  };

  const act = async (view: DeliveryProjectView, line: DeliveryLine, mode: 'review' | 'draft') => {
    setBusy(true);
    const outcome = await openDelivery(view.projectRoot, line.key, mode);
    setBusy(false);
    if (!outcome.ok) setError(outcome.error);
    await load();
  };

  const startFix = async (view: DeliveryProjectView, line: DeliveryLine) => {
    setBusy(true);
    const outcome = await startFixDelivery(view.projectRoot, line.key);
    setBusy(false);
    if (!outcome.ok) setError(outcome.error);
    await load();
  };

  const anyOn = views.some((view) => view.settings.enabled);
  const off = projects.filter((project) => !views.some((view) => view.projectRoot === project.rootPath && view.settings.enabled));

  return (
    <section aria-label="Start work from issues" className="flex flex-col gap-4 p-3">
      {error ? <p role="alert" className="text-sm text-red-600">{error}</p> : null}
      {!anyOn ? (
        <p className="text-sm text-neutral-700">Codoptic can start a run for each issue with a label, on its own branch, and prepare the pull request for your yes. Turn it on for a project to begin.</p>
      ) : null}
      {views.map((view) => {
        const project = projects.find((item) => item.rootPath === view.projectRoot) ?? { id: view.projectRoot, name: view.projectName, rootPath: view.projectRoot };
        return (
          <div key={view.projectRoot} className="flex flex-col gap-2 rounded border border-neutral-300 p-3">
            <label className="flex items-center gap-2 text-sm font-medium">
              <input type="checkbox" checked={view.settings.enabled} disabled={busy} onChange={(event) => void change(project, { enabled: event.target.checked })} />
              Start work from issues: {view.projectName}
            </label>
            {view.settings.enabled ? (
              <div className="flex flex-wrap items-center gap-3 text-sm">
                <label className="flex items-center gap-1" title="Issues with this label start a run. Only a label added by someone who can change the repository counts.">
                  Label
                  <input className="rounded border px-1" defaultValue={view.settings.label} maxLength={50} onBlur={(event) => event.target.value !== view.settings.label && void change(project, { label: event.target.value })} />
                </label>
                <label className="flex items-center gap-1" title="Wait: you say yes before a pull request opens. Draft: it opens as a draft by itself.">
                  Open
                  <select className="rounded border px-1" value={view.settings.openAs} disabled={busy} onChange={(event) => void change(project, { openAs: event.target.value as 'wait' | 'draft' })}>
                    <option value="wait">After my yes</option>
                    <option value="draft">As a draft by itself</option>
                  </select>
                </label>
                <label className="flex items-center gap-1" title="After a Codoptic pull request merges, watch the checks on main for a while.">
                  <input type="checkbox" checked={view.settings.watchMain} disabled={busy} onChange={(event) => void change(project, { watchMain: event.target.checked })} />
                  Watch main after merge
                </label>
                <label className="flex items-center gap-1" title="Off by default. On a public repository, pictures of screens are shown on pull requests only when this is on.">
                  <input type="checkbox" checked={view.settings.showScreenshotsOnPublic} disabled={busy} onChange={(event) => void change(project, { showScreenshotsOnPublic: event.target.checked })} />
                  Show screenshots on public pull requests
                </label>
              </div>
            ) : null}
            {view.settings.enabled ? (
              <ol className="flex flex-col gap-2">
                {view.lines.length === 0 ? <li className="text-sm text-neutral-600">No issue with the label yet.</li> : null}
                {view.lines.map((line) => (
                  <li key={line.key} className="flex flex-col gap-1 rounded bg-neutral-50 p-2 text-sm">
                    <div className="flex flex-wrap items-center gap-2">
                      <a className="font-medium underline" href={line.url} target="_blank" rel="noreferrer">#{line.issue} {line.title}</a>
                      {line.needsYou ? <span className="rounded bg-amber-100 px-1 text-xs">Needs you</span> : null}
                    </div>
                    <div className="flex flex-wrap gap-1" aria-label="Stages">
                      {STAGES.map((stage) => (
                        <span key={stage} className={`rounded px-2 py-0.5 text-xs ${line.done.includes(stage) ? 'bg-green-100' : line.current === stage ? 'bg-blue-100' : 'bg-neutral-200 text-neutral-500'}`} aria-current={line.current === stage ? 'step' : undefined}>
                          {stage}
                        </span>
                      ))}
                    </div>
                    <p className="text-neutral-700">{line.waitingFor}</p>
                    {line.prUrl ? <a className="text-xs underline" href={line.prUrl} target="_blank" rel="noreferrer">Pull request</a> : null}
                    {line.action === 'open_review' || line.action === 'open_draft' ? (
                      <div className="flex flex-wrap gap-2">
                        <Button disabled={busy} onClick={() => void act(view, line, 'review')}>Open for review</Button>
                        <Button disabled={busy} onClick={() => void act(view, line, 'draft')}>Open as draft</Button>
                      </div>
                    ) : line.action === 'start_fix' || line.action === 'retry_fix' ? (
                      <div className="flex flex-wrap gap-2">
                        <Button disabled={busy} onClick={() => void startFix(view, line)}>{ACTION_WORDS[line.action === 'retry_fix' ? 'retry_fix' : 'start_fix']}</Button>
                      </div>
                    ) : line.action === 'retry' ? (
                      <p className="text-xs text-neutral-600">{ACTION_WORDS.retry}</p>
                    ) : null}
                  </li>
                ))}
              </ol>
            ) : null}
          </div>
        );
      })}
      {off.length ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          {off.map((project) => (
            <Button key={project.id} disabled={busy} onClick={() => void change(project, { enabled: true })}>Start work from issues in {project.name}</Button>
          ))}
        </div>
      ) : null}
    </section>
  );
}
