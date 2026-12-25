'use client';

import { useEffect, useState } from 'react';
import { planSteps } from '@/lib/code-space/planVersionText';

/** One saved plan version, as the plan-versions route returns it. */
interface PlanVersionView {
  filePath: string;
  createdAt: number;
  parentFilePath?: string;
  comments?: string;
  stepTitle?: string;
  changes?: { added: number; removed: number; sectionsChanged: string[] };
}

export interface PlanRevisionRequest {
  comments: string;
  stepIndex?: number;
  stepTitle?: string;
}

interface PlanRevisionPanelProps {
  sessionId: string;
  projectRoot: string;
  /** The current plan file (the latest version). */
  planPath: string;
  planContent: string;
  /** True while a run is going: a revision waits for the run to finish. */
  disabled: boolean;
  onOpenPlanFile: (filePath: string) => void;
  onRequestRevision: (request: PlanRevisionRequest & { basePlanPath: string }) => void;
}

const COMMENT_LIMIT = 4_000;

/**
 * Sends a plan back with comments, and lists its versions. Only the current version can be revised or built; earlier
 * versions stay viewable with their comments and what changed.
 */
export function PlanRevisionPanel({
  sessionId,
  projectRoot,
  planPath,
  planContent,
  disabled,
  onOpenPlanFile,
  onRequestRevision,
}: PlanRevisionPanelProps) {
  const [versions, setVersions] = useState<PlanVersionView[]>([]);
  const [showVersions, setShowVersions] = useState(false);
  const [composing, setComposing] = useState(false);
  const [comments, setComments] = useState('');
  const [stepIndex, setStepIndex] = useState<number | null>(null);
  const steps = planSteps(planContent);
  const selectedStep = stepIndex === null ? undefined : steps[stepIndex];

  // Reload the list when a new version arrives (the plan path changes) or the run ends (disabled goes false).
  useEffect(() => {
    let cancelled = false;
    fetch(`/api/code-space/sessions/${encodeURIComponent(sessionId)}/plan-versions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectRoot }),
    })
      .then((response) => (response.ok ? (response.json() as Promise<{ versions: PlanVersionView[] }>) : null))
      .then((body) => {
        // Only a list is kept: any other answer leaves the list empty rather than breaking the panel.
        if (!cancelled && body && Array.isArray(body.versions)) setVersions(body.versions);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [sessionId, projectRoot, planPath, disabled]);

  const latest = versions.at(-1)?.filePath ?? planPath;
  const send = () => {
    const text = comments.trim();
    if (!text || disabled) return;
    onRequestRevision({
      basePlanPath: planPath,
      comments: text,
      ...(selectedStep ? { stepIndex: selectedStep.index, stepTitle: selectedStep.title } : {}),
    });
    setComments('');
    setStepIndex(null);
    setComposing(false);
  };

  return (
    <section aria-label="Plan versions and comments" className="rounded border border-ink-700 bg-ink-900 p-2 text-[13px] text-ink-100">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setShowVersions((open) => !open)}
          aria-expanded={showVersions}
          className="rounded text-left font-semibold text-ink-100 hover:text-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
        >
          Plan versions{versions.length ? ` (${versions.length})` : ''}
        </button>
        {!composing && (
          <button
            type="button"
            disabled={disabled}
            onClick={() => setComposing(true)}
            title={disabled ? 'Wait for the run to finish before sending the plan back' : 'Send this plan back with comments'}
            className="rounded border border-ink-700 px-2 py-1 font-medium text-ink-100 hover:bg-ink-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-40"
          >
            Request changes
          </button>
        )}
      </div>

      {composing && (
        <div className="mt-2 space-y-2">
          <label className="block">
            <span className="text-[13px] text-ink-400">Your comments. The plan is revised, and earlier versions are kept.</span>
            <textarea
              value={comments}
              onChange={(event) => setComments(event.target.value.slice(0, COMMENT_LIMIT))}
              rows={3}
              className="mt-1 w-full rounded border border-ink-700 bg-ink-950 px-2 py-1 text-[13px] text-ink-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
              placeholder="For example: keep the schema change out of this plan"
            />
          </label>
          {steps.length > 0 && (
            <label className="block">
              <span className="text-[13px] text-ink-400">About one step (optional)</span>
              <select
                value={stepIndex ?? ''}
                onChange={(event) => setStepIndex(event.target.value === '' ? null : Number(event.target.value))}
                className="mt-1 w-full rounded border border-ink-700 bg-ink-950 px-2 py-1 text-[13px] text-ink-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
              >
                <option value="">Whole plan</option>
                {steps.map((step) => (
                  <option key={step.index} value={step.index}>
                    {step.title}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setComposing(false);
                setComments('');
                setStepIndex(null);
              }}
              className="rounded border border-ink-700 px-2 py-1 text-ink-100 hover:bg-ink-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={send}
              disabled={!comments.trim() || disabled}
              className="rounded bg-accent px-2 py-1 font-semibold text-on-accent hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-40"
            >
              Revise plan
            </button>
          </div>
        </div>
      )}

      {showVersions && (
        <ol className="mt-2 space-y-2">
          {versions.length === 0 && <li className="text-ink-400">No earlier versions recorded.</li>}
          {versions.map((version, index) => {
            const isLatest = version.filePath === latest;
            return (
              <li key={version.filePath} className="rounded border border-ink-800 p-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium">
                    Version {index + 1}
                    {isLatest ? ' · current' : ''}
                  </span>
                  <button
                    type="button"
                    onClick={() => onOpenPlanFile(version.filePath)}
                    className="text-accent underline underline-offset-2 hover:text-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
                  >
                    View
                  </button>
                </div>
                {version.comments && (
                  <div className="mt-1 text-ink-400">
                    Asked for{version.stepTitle ? ` (step: ${version.stepTitle})` : ''}: {version.comments}
                  </div>
                )}
                {version.changes && (
                  <div className="mt-1 text-ink-400">
                    {version.changes.added || version.changes.removed
                      ? `+${version.changes.added} / −${version.changes.removed} lines${version.changes.sectionsChanged.length ? `; sections changed: ${version.changes.sectionsChanged.join(', ')}` : ''}`
                      : 'No lines changed.'}
                  </div>
                )}
                {!isLatest && <div className="mt-1 text-ink-400">A newer version exists, so this one cannot be built.</div>}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
