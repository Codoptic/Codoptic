'use client';

import {
  Download,
  FileCode2,
  Maximize2,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  RotateCcw,
} from 'lucide-react';
import { ProjectToolbar } from '@/components/diagram/ProjectToolbar';
import { useDiagramStore } from '@/lib/state/store';

interface TopBarProps {
  onExportPng: () => void;
  onExportSvg: () => void;
  onCopyPng: () => Promise<void>;
  onResetLayout: () => void;
  onFitView: () => void;
  isEditorVisible: boolean;
  isInspectorVisible: boolean;
  onToggleEditor: () => void;
  onToggleInspector: () => void;
}

export function TopBar({
  onExportPng,
  onExportSvg,
  onCopyPng,
  onResetLayout,
  onFitView,
  isEditorVisible,
  isInspectorVisible,
  onToggleEditor,
  onToggleInspector,
}: TopBarProps) {
  const mode = useDiagramStore((s) => s.mode);

  return (
    <header className="z-20 flex min-h-14 flex-wrap items-center justify-end gap-x-4 gap-y-2 border-b border-ink-700 bg-ink-900 px-4 py-2">
      <div className="flex flex-wrap items-center justify-end gap-2 text-xs">
        {mode === 'editor' && (
          <>
            <button
              onClick={onFitView}
              className="surface-transition inline-flex h-9 w-9 items-center justify-center rounded-md border border-accent/15 bg-ink-850 text-ink-300 hover:border-accent/45 hover:text-ink-100"
              type="button"
              title="Fit view"
              aria-label="Fit view"
            >
              <Maximize2 size={16} />
            </button>
            <button
              onClick={onResetLayout}
              className="surface-transition inline-flex h-9 w-9 items-center justify-center rounded-md border border-accent/15 bg-ink-850 text-ink-300 hover:border-accent/45 hover:text-ink-100"
              type="button"
              title="Reset layout"
              aria-label="Reset layout"
            >
              <RotateCcw size={16} />
            </button>
            <span className="mx-1 h-8 w-px bg-accent/15" />
            <button
              onClick={onToggleEditor}
              className={`surface-transition inline-flex h-9 w-9 items-center justify-center rounded-md border ${
                isEditorVisible
                  ? 'border-accent/45 bg-accent/15 text-accent'
                  : 'border-accent/15 bg-ink-850 text-ink-300 hover:border-accent/45 hover:text-ink-100'
              }`}
              type="button"
              title={isEditorVisible ? 'Hide code editor' : 'Show code editor'}
              aria-label={isEditorVisible ? 'Hide code editor' : 'Show code editor'}
              aria-pressed={isEditorVisible}
            >
              {isEditorVisible ? <PanelLeftClose size={16} /> : <PanelLeftOpen size={16} />}
            </button>
            <button
              onClick={onToggleInspector}
              className={`surface-transition inline-flex h-9 w-9 items-center justify-center rounded-md border ${
                isInspectorVisible
                  ? 'border-accent/45 bg-accent/15 text-accent'
                  : 'border-accent/15 bg-ink-850 text-ink-300 hover:border-accent/45 hover:text-ink-100'
              }`}
              type="button"
              title={isInspectorVisible ? 'Hide inspector' : 'Show inspector'}
              aria-label={isInspectorVisible ? 'Hide properties inspector' : 'Show properties inspector'}
              aria-pressed={isInspectorVisible}
            >
              {isInspectorVisible ? <PanelRightClose size={16} /> : <PanelRightOpen size={16} />}
            </button>
            <span className="mx-1 h-8 w-px bg-accent/15" />
            <button
              onClick={onExportSvg}
              className="surface-transition inline-flex h-9 items-center gap-2 rounded-md border border-accent/15 bg-ink-850 px-3 text-ink-200 hover:border-accent/45"
              type="button"
            >
              <FileCode2 size={15} />
              SVG
            </button>
            <button
              onClick={onExportPng}
              className="surface-transition inline-flex h-9 items-center gap-2 rounded-md border border-accent/45 bg-accent/15 px-3 font-medium text-accent hover:bg-accent/20"
              type="button"
            >
              <Download size={15} />
              PNG
            </button>
            <span className="mx-1 h-8 w-px bg-accent/15" />
            <ProjectToolbar onCopyPng={onCopyPng} />
          </>
        )}
      </div>
    </header>
  );
}
