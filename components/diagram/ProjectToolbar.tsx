'use client';

import { useShortcutLabel } from './useShortcutLabel';
import { useCallback, useEffect, useState } from 'react';
import { Clipboard, Download, Eye, FileJson, FileCode2, FolderOpen, GitBranch, Image as ImageIcon, Link, Save, ScanSearch, RotateCcw, X, Files } from 'lucide-react';
import { IconButton, Menu, type MenuItem } from '@/components/ui';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { ProjectDialog } from './ProjectDialog';
import { VersionsDialog } from './VersionsDialog';
import { downloadProject, saveProject } from '@/lib/state/persistence';
import { buildProjectFile } from '@/lib/state/projectSnapshot';
import { flushDraftSave, useDiagramStore } from '@/lib/state/store';

type Tone = 'info' | 'error';

export interface ProjectToolbarProps {
  projectName: string;
  onProjectNameChange: (name: string) => void;
  /** Copies the rendered diagram as a PNG. The canvas owns the SVG, so the workspace supplies these. */
  onCopyPng: () => Promise<void>;
  onExportPng: () => void;
  onExportSvg: () => void;
  /** Opens the full export dialog: diagram formats, code and instructions. */
  onOpenExport: () => void;
  onResetLayout: () => void;
  /** Reveals the "Check against code" section of the inspector. */
  onCheckAgainstCode: () => void;
}

/**
 * The project actions for the diagram toolbar: one Save icon, an Export menu and a Project menu. The status of the last action
 * shows as a toast, which a person can dismiss; an error stays until they do, or until the next action replaces it.
 */
export function ProjectToolbar({
  projectName,
  onProjectNameChange,
  onCopyPng,
  onExportPng,
  onExportSvg,
  onOpenExport,
  onResetLayout,
  onCheckAgainstCode,
}: ProjectToolbarProps) {
  const saveKey = useShortcutLabel('Ctrl+S');
  const [projectsOpen, setProjectsOpen] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [status, setStatus] = useState<{ text: string; tone: Tone } | null>(null);
  const [busy, setBusy] = useState(false);

  const report = useCallback((text: string, tone: Tone) => setStatus({ text, tone }), []);

  // A success clears itself after a few seconds. An error waits for the reader.
  useEffect(() => {
    if (status?.tone !== 'info') return;
    const timer = window.setTimeout(() => setStatus(null), 5000);
    return () => window.clearTimeout(timer);
  }, [status]);

  const save = async () => {
    setBusy(true);
    try {
      await saveProject(buildProjectFile(projectName));
      report(`Saved "${projectName}".`, 'info');
    } catch (err) {
      report(`The project could not be saved. ${err instanceof Error ? err.message : 'Try again.'}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const exportJson = () => {
    try {
      downloadProject(buildProjectFile(projectName));
      report(`Exported "${projectName}" as a JSON file.`, 'info');
    } catch (err) {
      report(`The JSON file could not be exported. ${err instanceof Error ? err.message : 'Try again.'}`, 'error');
    }
  };

  const copyPng = async () => {
    setBusy(true);
    try {
      await onCopyPng();
      report('Copied the diagram as a PNG. Paste it into another app.', 'info');
    } catch (err) {
      report(
        `The PNG could not be copied. ${err instanceof Error ? err.message : 'Your browser may block clipboard images.'}`,
        'error',
      );
    } finally {
      setBusy(false);
    }
  };

  const exportItems: MenuItem[] = [
    { id: 'png', label: 'PNG picture', hint: 'For slides and documents', icon: ImageIcon, onSelect: onExportPng },
    { id: 'svg', label: 'SVG drawing', hint: 'Vector, scales without blur', icon: FileCode2, onSelect: onExportSvg },
    { id: 'copy', label: 'Copy as PNG', hint: 'Paste into another app', icon: Clipboard, onSelect: () => void copyPng() },
    { id: 'json', label: 'Project file (JSON)', hint: 'Restore it with Projects', icon: FileJson, onSelect: exportJson },
    { id: 'more', label: 'Code, instructions and more…', hint: 'Choose formats and layers', icon: Files, separated: true, onSelect: onOpenExport },
  ];

  const evidenceVisible = useDiagramStore((s) => s.evidenceVisible);
  const draftSaveFailed = useDiagramStore((s) => s.draftSaveFailed);
  const setEvidenceVisible = useDiagramStore((s) => s.setEvidenceVisible);
  const viewItems: MenuItem[] = [
    { id: 'evidence', label: 'Show source state', hint: 'A small icon on each box: linked, moved, removed or no source', icon: Link, checked: evidenceVisible, onSelect: () => setEvidenceVisible(!evidenceVisible) },
  ];

  const projectItems: MenuItem[] = [
    { id: 'projects', label: 'Open or import a project…', hint: 'Saved projects, DSL, Mermaid files', icon: FolderOpen, onSelect: () => setProjectsOpen(true) },
    { id: 'versions', label: 'Version history', hint: 'Compare or restore earlier saves', icon: GitBranch, onSelect: () => setVersionsOpen(true) },
    { id: 'drift', label: 'Check against code', hint: 'Find where the diagram has drifted', icon: ScanSearch, onSelect: onCheckAgainstCode },
    { id: 'reset', label: 'Reset node positions', hint: 'Clears every position you dragged', icon: RotateCcw, tone: 'warn', separated: true, onSelect: () => setResetOpen(true) },
  ];

  return (
    <div role="toolbar" aria-label="Project actions" className="flex shrink-0 items-center gap-1">
      <IconButton icon={Save} label="Save project" shortcut={saveKey} tone="good" busy={busy} onClick={() => void save()} />
      {draftSaveFailed && (
        <button
          type="button"
          role="status"
          onClick={() => void flushDraftSave()}
          title="Your latest changes could not be saved in this browser. Click to try again."
          className="min-h-8 rounded-md border border-danger/50 px-2 text-[13px] text-danger hover:bg-danger/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
        >
          Not saved
        </button>
      )}
      <Menu
        label="Export"
        items={exportItems}
        width={260}
        trigger={(props) => <IconButton icon={Download} label="Export" tone="go" {...props} />}
      />
      <Menu
        label="View"
        items={viewItems}
        width={280}
        trigger={(props) => <IconButton icon={Eye} label="View" tone="plain" {...props} />}
      />
      <Menu
        label="Project"
        items={projectItems}
        width={280}
        trigger={(props) => <IconButton icon={FolderOpen} label="Project actions" tone="plain" {...props} />}
      />

      <p
        role="status"
        aria-live="polite"
        className={`fixed bottom-20 left-1/2 z-40 flex max-w-[min(480px,calc(100vw-32px))] -translate-x-1/2 items-start gap-2 rounded-lg border border-ink-700 bg-ink-800 py-2 pl-3 pr-1.5 text-[13px] leading-5 shadow-xl ${
          status ? '' : 'sr-only'
        } ${status?.tone === 'error' ? 'text-danger' : 'text-ink-200'}`}
      >
        <span className="min-w-0 flex-1 break-words">{status?.text ?? ''}</span>
        {status && <IconButton icon={X} label="Dismiss message" size="sm" onClick={() => setStatus(null)} />}
      </p>

      <ProjectDialog
        open={projectsOpen}
        onClose={() => setProjectsOpen(false)}
        projectName={projectName}
        onProjectNameChange={onProjectNameChange}
        onStatus={report}
      />
      <VersionsDialog open={versionsOpen} onClose={() => setVersionsOpen(false)} projectName={projectName} onStatus={report} />
      <ConfirmDialog
        open={resetOpen}
        title="Reset node positions"
        message="Every node and group goes back to the automatic layout. Positions you dragged are cleared. The diagram itself is not changed."
        confirmLabel="Reset positions"
        onConfirm={() => {
          setResetOpen(false);
          onResetLayout();
          report('Positions reset to the automatic layout.', 'info');
        }}
        onCancel={() => setResetOpen(false)}
      />
    </div>
  );
}
