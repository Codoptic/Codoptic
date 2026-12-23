'use client';

import { useCallback, useEffect, useState } from 'react';
import { Clipboard, FolderOpen, GitBranch, Save, FileJson } from 'lucide-react';
import { ProjectDialog } from './ProjectDialog';
import { VersionsDialog } from './VersionsDialog';
import { downloadProject, saveProject } from '@/lib/state/persistence';
import { buildProjectFile } from '@/lib/state/projectSnapshot';

const NAME_KEY = 'codoptic:project-name';
const DEFAULT_NAME = 'Untitled diagram';

type Tone = 'info' | 'error';

interface ProjectToolbarProps {
  /** Copies the rendered diagram as a PNG. The page owns the canvas, so it supplies this. */
  onCopyPng: () => Promise<void>;
}

function readStoredName(): string {
  if (typeof window === 'undefined') return DEFAULT_NAME;
  try {
    return window.sessionStorage.getItem(NAME_KEY)?.trim() || DEFAULT_NAME;
  } catch {
    return DEFAULT_NAME;
  }
}

const buttonBase =
  'surface-transition inline-flex h-9 items-center gap-2 rounded-full border px-3 text-[13px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50';
const buttonQuiet = `${buttonBase} border-accent/15 bg-ink-850 text-ink-200 hover:-translate-y-0.5 hover:border-accent/45`;

/**
 * The project actions beside the export buttons: Projects, Versions, Save, JSON and Copy PNG, with one status line.
 */
export function ProjectToolbar({ onCopyPng }: ProjectToolbarProps) {
  // Read once on mount. The server renders the default name, and the name is shown only inside the dialogs.
  const [projectName, setProjectName] = useState(readStoredName);
  const [projectsOpen, setProjectsOpen] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [status, setStatus] = useState<{ text: string; tone: Tone } | null>(null);
  const [busy, setBusy] = useState(false);

  const changeName = useCallback((name: string) => {
    setProjectName(name);
    try {
      window.sessionStorage.setItem(NAME_KEY, name);
    } catch {
      // Session storage can be blocked; the name then resets on reload, which is harmless.
    }
  }, []);

  const report = useCallback((text: string, tone: Tone) => setStatus({ text, tone }), []);

  // The notice floats over the canvas, so a success clears itself. An error stays until the next action.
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

  return (
    <div className="relative flex flex-wrap items-center gap-2" aria-label="Project actions" role="toolbar">
      <button type="button" className={buttonQuiet} onClick={() => setProjectsOpen(true)} aria-haspopup="dialog">
        <FolderOpen size={15} aria-hidden="true" />
        Projects
      </button>
      <button type="button" className={buttonQuiet} onClick={() => setVersionsOpen(true)} aria-haspopup="dialog">
        <GitBranch size={15} aria-hidden="true" />
        Versions
      </button>
      <button type="button" className={buttonQuiet} onClick={save} disabled={busy}>
        <Save size={15} aria-hidden="true" />
        Save
      </button>
      <button type="button" className={buttonQuiet} onClick={exportJson}>
        <FileJson size={15} aria-hidden="true" />
        JSON
      </button>
      <button type="button" className={buttonQuiet} onClick={copyPng} disabled={busy}>
        <Clipboard size={15} aria-hidden="true" />
        Copy PNG
      </button>
      <p
        role="status"
        aria-live="polite"
        title={status?.text}
        className={`absolute right-0 top-full z-30 mt-3 max-w-[360px] truncate rounded-lg border border-accent/15 bg-ink-900 px-3 py-1.5 text-[13px] ${
          status ? '' : 'sr-only'
        } ${status?.tone === 'error' ? 'text-accent-warm' : 'text-ink-300'}`}
      >
        {status?.text ?? ''}
      </p>

      <ProjectDialog
        open={projectsOpen}
        onClose={() => setProjectsOpen(false)}
        projectName={projectName}
        onProjectNameChange={changeName}
        onStatus={report}
      />
      <VersionsDialog open={versionsOpen} onClose={() => setVersionsOpen(false)} projectName={projectName} onStatus={report} />
    </div>
  );
}
