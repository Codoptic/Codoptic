'use client';

import { ChevronRight, FileText, MessageSquarePlus, Send, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button, Field, IconButton, field } from '@/components/ui';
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
  const [versionsError, setVersionsError] = useState<string | null>(null);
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
        if (cancelled) return;
        // Only a list is kept: any other answer leaves the list empty rather than breaking the panel.
        if (body && Array.isArray(body.versions)) {
          setVersions(body.versions);
          setVersionsError(null);
        } else {
          setVersionsError('Could not load earlier versions. Try again.');
        }
      })
      .catch(() => {
        if (!cancelled) setVersionsError('Could not load earlier versions. Try again.');
      });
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
    <div role="group" aria-label="Plan versions and comments" className="border-t border-ink-700 px-3 py-1 text-ink-100">
      <div className="flex min-h-9 items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setShowVersions((open) => !open)}
          aria-expanded={showVersions}
          className="ui-target flex min-h-9 items-center gap-1 rounded-md text-left text-ink-400 hover:text-ink-100"
        >
          <ChevronRight size={16} aria-hidden className={`transition-transform duration-150 ${showVersions ? 'rotate-90' : ''}`} />
          Versions{versions.length ? ` (${versions.length})` : ''}
        </button>
        {showVersions && versionsError && <p role="alert" className="min-w-0 flex-1 text-right text-[13px] text-danger">{versionsError}</p>}
        {!composing && <IconButton icon={MessageSquarePlus} label="Request changes" tip={disabled ? 'Wait for the run to finish' : 'Ask for changes'} tone="change" disabled={disabled} onClick={() => setComposing(true)} />}
      </div>

      {composing && (
        <form
          className="space-y-3 py-2"
          onSubmit={(event) => {
            event.preventDefault();
            send();
          }}
        >
          <Field label="What should change? Earlier versions are kept.">
            <textarea autoFocus value={comments} onChange={(event) => setComments(event.target.value.slice(0, COMMENT_LIMIT))} rows={3} className={`${field} py-2`} placeholder="For example: keep the schema change out of this plan" />
          </Field>
          {steps.length > 0 && (
            <Field label="About one step (optional)">
              <select value={stepIndex ?? ''} onChange={(event) => setStepIndex(event.target.value === '' ? null : Number(event.target.value))} className={field}>
                <option value="">Whole plan</option>
                {steps.map((step) => (
                  <option key={step.index} value={step.index}>{step.title}</option>
                ))}
              </select>
            </Field>
          )}
          <div className="flex justify-end gap-2">
            <Button
              icon={X}
              onClick={() => {
                setComposing(false);
                setComments('');
                setStepIndex(null);
              }}
            >
              Cancel
            </Button>
            <Button type="submit" icon={Send} tone="go" filled disabled={!comments.trim() || disabled}>Revise plan</Button>
          </div>
        </form>
      )}

      {showVersions && (
        <ol className="divide-y divide-ink-700">
          {versions.length === 0 && <li className="py-2 text-ink-400">No earlier versions.</li>}
          {versions.map((version, index) => {
            const isLatest = version.filePath === latest;
            return (
              <li key={version.filePath} className="flex items-start gap-2 py-2">
                <div className="min-w-0 flex-1">
                  <p className="font-medium">Version {index + 1}{isLatest ? ', current' : ''}</p>
                  {version.comments && <p className="text-ink-400">Asked for{version.stepTitle ? ` (step: ${version.stepTitle})` : ''}: {version.comments}</p>}
                  {version.changes && (
                    <p className="text-ink-400">
                      {version.changes.added || version.changes.removed
                        ? `+${version.changes.added} / −${version.changes.removed} lines${version.changes.sectionsChanged.length ? `; sections changed: ${version.changes.sectionsChanged.join(', ')}` : ''}`
                        : 'No lines changed.'}
                    </p>
                  )}
                  {!isLatest && <p className="text-ink-400">A newer version exists, so this one cannot be built.</p>}
                </div>
                <IconButton icon={FileText} label={`Open version ${index + 1}`} tip="Open" onClick={() => onOpenPlanFile(version.filePath)} />
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
