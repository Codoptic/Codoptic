'use client';

interface PlanLinkProps {
  filePath?: string;
  disabled?: boolean;
  buildStatus?: 'available' | 'running' | 'completed' | 'failed';
  onView: (filePath: string) => void;
  onRun: (filePath: string) => void;
}

export function PlanLink({ filePath, disabled = false, buildStatus = 'available', onView, onRun }: PlanLinkProps) {
  if (!filePath) return null;
  const showBuildButton = buildStatus !== 'completed';
  const buildDisabled = disabled || buildStatus === 'running';
  return (
    <div className="rounded border border-accent/40 bg-ink-900 p-2">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-[13px] font-semibold text-ink-100">Editable plan generated</div>
          <div className="mt-0.5 truncate text-[13px] text-ink-400" title={filePath}>{filePath}</div>
        </div>
        {showBuildButton && (
          <button
            type="button"
            disabled={buildDisabled}
            onClick={() => onRun(filePath)}
            className="rounded bg-accent px-2 py-1 text-[13px] font-semibold text-on-accent hover:bg-accent disabled:cursor-not-allowed disabled:opacity-40"
          >
            {buildStatus === 'running' ? 'Building…' : 'Build'}
          </button>
        )}
      </div>
      <button
        type="button"
        onClick={() => onView(filePath)}
        className="mt-2 text-[13px] text-accent underline underline-offset-2 hover:text-accent"
      >
        View plan...
      </button>
    </div>
  );
}
