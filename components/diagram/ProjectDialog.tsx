'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { ProjectDialogShell } from './ProjectDialogShell';
import { deleteProject, freeProjectName, listProjects, loadProject, renameProject, saveProject, type ProjectFile } from '@/lib/state/persistence';
import { renameProjectVersions } from '@/lib/state/versionStore';
import { buildProjectFile, currentSnapshot, currentViewport, keepCurrent, openSnapshot } from '@/lib/state/projectSnapshot';
import { describeSchemaError, projectFileSchema } from '@/lib/state/projectSchema';
import type { Overrides } from '@/lib/state/store';
import { MAX_OPEN_FILE_BYTES, nameFromFile, openDiagramText, OpenFileError, type OpenNotice } from '@/lib/import/openDiagram';

export const PROJECT_NAME_MAX = 120;

/**
 * Reads a file as text. A UTF-16 file (Windows editors save that) reads as two replacement characters when decoded as
 * UTF-8, so only then are its bytes read again and decoded by the byte-order mark.
 */
async function readFileText(file: File): Promise<string> {
  const text = await file.text();
  if (!text.startsWith('\uFFFD\uFFFD')) return text;
  const bytes = await new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(file);
  });
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  return text;
}

export interface ProjectDialogProps {
  open: boolean;
  onClose: () => void;
  projectName: string;
  /** Called when the current project changes name (saved under a new name, renamed, or opened). */
  onProjectNameChange: (name: string) => void;
  onStatus: (message: string, tone: 'info' | 'error') => void;
}

const SAVED_FORMAT = new Intl.DateTimeFormat('en-AU', { dateStyle: 'medium', timeStyle: 'short' });

export function formatSavedAt(timestamp: number): string {
  return Number.isFinite(timestamp) && timestamp > 0 ? SAVED_FORMAT.format(timestamp) : 'Unknown date';
}

const NOTICE_KIND: Record<OpenNotice['kind'], string> = {
  unsupported: 'Not imported',
  approximated: 'Approximated',
  error: 'Error',
  warning: 'Warning',
};


export function validProjectName(raw: string): string | null {
  const name = raw.trim();
  if (!name) return 'Enter a name for the project.';
  if (name.length > PROJECT_NAME_MAX) return `Keep the name to ${PROJECT_NAME_MAX} characters or fewer.`;
  return null;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : 'Something went wrong. Try again.';
}

export function ProjectDialog({ open, onClose, ...rest }: ProjectDialogProps) {
  return (
    <ProjectDialogShell open={open} onClose={onClose} title="Projects" description={`Current project: ${rest.projectName}`}>
      <ProjectDialogContent onClose={onClose} {...rest} />
    </ProjectDialogShell>
  );
}

/** Mounted only while the dialog is open, so every opening starts from a fresh draft and no stale error. */
function ProjectDialogContent({ onClose, projectName, onProjectNameChange, onStatus }: Omit<ProjectDialogProps, 'open'>) {
  const [nameDraft, setNameDraft] = useState(projectName);
  const [projects, setProjects] = useState<ProjectFile[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [notices, setNotices] = useState<{ source: string; items: OpenNotice[] } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const nameId = useId();
  const fileId = useId();

  const refresh = useCallback(async () => {
    try {
      const rows = await listProjects();
      setListError(null);
      setProjects([...rows].sort((a, b) => b.savedAt - a.savedAt));
    } catch (err) {
      setProjects([]);
      setListError(`The saved projects could not be read. ${errorText(err)}`);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const save = async () => {
    const problem = validProjectName(nameDraft);
    if (problem) {
      setNameError(problem);
      return;
    }
    const name = nameDraft.trim();
    setBusy(true);
    try {
      if (name !== projectName && (await loadProject(name))) {
        setNameError(`A project called "${name}" already exists. Choose another name, or open that project first.`);
        return;
      }
      await saveProject(buildProjectFile(name));
      onProjectNameChange(name);
      onStatus(`Saved "${name}".`, 'info');
      setNameError(null);
      await refresh();
    } catch (err) {
      onStatus(`The project could not be saved. ${errorText(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const rename = async () => {
    const problem = validProjectName(nameDraft);
    if (problem) {
      setNameError(problem);
      return;
    }
    const name = nameDraft.trim();
    if (name === projectName) return;
    setBusy(true);
    try {
      const result = await renameProject(projectName, name);
      if (result === 'exists') {
        setNameError(`A project called "${name}" already exists. Choose another name.`);
        return;
      }
      // The project itself is renamed at this point, so the screen must follow it even if its history cannot move.
      let historyMoved = true;
      let historyProblem = '';
      if (result === 'renamed') {
        try {
          await renameProjectVersions(projectName, name);
        } catch (err) {
          historyMoved = false;
          historyProblem = errorText(err);
        }
      }
      onProjectNameChange(name);
      if (!historyMoved) {
        onStatus(
          `Renamed the project to "${name}", but its version history could not be moved, so its earlier versions are still under "${projectName}". ${historyProblem}`,
          'error',
        );
      } else {
        onStatus(
          result === 'renamed' ? `Renamed the project to "${name}".` : `The project is now called "${name}". Save it to keep it.`,
          'info',
        );
      }
      setNameError(null);
      await refresh();
    } catch (err) {
      onStatus(`The project could not be renamed. ${errorText(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const openSaved = async (name: string) => {
    setBusy(true);
    try {
      const stored = await loadProject(name);
      if (!stored) {
        onStatus(`"${name}" is no longer saved. Refresh the list.`, 'error');
        await refresh();
        return;
      }
      const parsed = projectFileSchema.safeParse(stored);
      if (!parsed.success) {
        onStatus(`"${name}" is damaged and cannot be opened. ${describeSchemaError(parsed.error)}`, 'error');
        return;
      }
      const file = parsed.data;
      if (!(await keepCurrent(projectName, `Before opening ${file.name}`))) throw new Error('The diagram on screen could not be kept first.');
      openSnapshot({ dsl: file.dsl, overrides: file.overrides, diagramType: file.diagramType }, file.viewport);
      onProjectNameChange(file.name);
      onStatus(`Opened "${file.name}".`, 'info');
      onClose();
    } catch (err) {
      onStatus(`"${name}" could not be opened. ${errorText(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const confirmDelete = async (name: string) => {
    setBusy(true);
    try {
      await deleteProject(name);
      setPendingDelete(null);
      onStatus(`Deleted "${name}". The diagram on screen is unchanged.`, 'info');
      await refresh();
    } catch (err) {
      onStatus(`"${name}" could not be deleted. ${errorText(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const onFileChosen = async (file: File | undefined) => {
    setFileError(null);
    setNotices(null);
    if (!file) return;
    if (file.size > MAX_OPEN_FILE_BYTES) {
      setFileError('The file is larger than 2 MB. Split the diagram into smaller layers.');
      return;
    }
    setBusy(true);
    try {
      const text = await readFileText(file);
      const opened = openDiagramText(text, file.name);
      if (opened.kind === 'project') {
        // Same rule as opening a saved project: if the diagram on screen cannot be kept, do not replace it.
        if (!(await keepCurrent(projectName, `Before opening ${file.name}`))) throw new Error('The diagram on screen could not be kept first.');
        const name = await freeProjectName(opened.project.name);
        openSnapshot({ dsl: opened.project.dsl, overrides: opened.project.overrides, diagramType: opened.project.diagramType }, opened.project.viewport);
        onProjectNameChange(name);
        onStatus(`Opened the project "${name}" from ${file.name}.`, 'info');
        onClose();
        return;
      }
      if (!(await keepCurrent(projectName, `Before opening ${file.name}`))) throw new Error('The diagram on screen could not be kept first.');
      const name = await freeProjectName(nameFromFile(file.name));
      openSnapshot({ dsl: opened.dsl, overrides: emptyOverrides(), diagramType: currentSnapshot().diagramType }, currentViewport());
      onProjectNameChange(name);
      setNameDraft(name);
      const kind = opened.kind === 'mermaid' ? `Mermaid ${opened.diagramKind}` : 'DSL text';
      const noteCount = opened.notices.length;
      onStatus(`Opened ${file.name} as ${kind}${noteCount ? `, with ${noteCount} note${noteCount === 1 ? '' : 's'}` : ''}.`, 'info');
      setNotices({ source: file.name, items: opened.notices });
    } catch (err) {
      setFileError(err instanceof OpenFileError ? err.message : `The file could not be opened. ${errorText(err)}`);
    } finally {
      setBusy(false);
      if (fileInput.current) fileInput.current.value = '';
    }
  };

  return (
    <>
      <section aria-labelledby={`${nameId}-heading`} className="space-y-3">
        <h3 id={`${nameId}-heading`} className="text-[13px] font-medium text-ink-200">
          Save and rename
        </h3>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <label className="flex min-w-0 flex-1 flex-col gap-1" htmlFor={nameId}>
            <span className="text-[13px] text-ink-300">Project name</span>
            <input
              id={nameId}
              value={nameDraft}
              maxLength={PROJECT_NAME_MAX + 20}
              onChange={(e) => {
                setNameDraft(e.target.value);
                setNameError(null);
              }}
              aria-invalid={nameError ? true : undefined}
              aria-describedby={nameError ? `${nameId}-error` : undefined}
              className="ui-target h-9 rounded-md border border-accent/20 bg-ink-850 px-3 text-[13px] text-ink-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
            />
          </label>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={save}
              disabled={busy}
              className="ui-target inline-flex h-9 items-center rounded-full border border-accent/45 bg-accent/15 px-4 text-[13px] font-medium text-accent hover:bg-accent/20 disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
            >
              Save project
            </button>
            <button
              type="button"
              onClick={rename}
              disabled={busy || nameDraft.trim() === projectName}
              className="ui-target inline-flex h-9 items-center rounded-full border border-accent/15 bg-ink-850 px-4 text-[13px] text-ink-200 hover:border-accent/45 disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
            >
              Rename saved project
            </button>
          </div>
        </div>
        {nameError ? (
          <p id={`${nameId}-error`} role="alert" className="text-[13px] text-accent-warm">
            {nameError}
          </p>
        ) : null}
      </section>

      <section aria-labelledby={`${nameId}-recent`} className="mt-6 space-y-3">
        <h3 id={`${nameId}-recent`} className="text-[13px] font-medium text-ink-200">
          Open recent
        </h3>
        {projects === null ? <p className="text-[13px] text-ink-400">Loading saved projects...</p> : null}
        {listError ? (
          <p role="alert" className="text-[13px] text-accent-warm">
            {listError}
          </p>
        ) : null}
        {projects && projects.length === 0 && !listError ? (
          <p className="text-[13px] text-ink-400">No saved projects yet. Save the current diagram to see it here.</p>
        ) : null}
        {projects && projects.length > 0 ? (
          <ul className="divide-y divide-accent/10 rounded-lg border border-accent/15">
            {projects.map((project) => (
              <li key={project.name} className="flex flex-col gap-2 px-3 py-2 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="truncate text-[13px] text-ink-100" title={project.name}>
                    {project.name}
                    {project.name === projectName ? <span className="ml-2 text-accent">(current)</span> : null}
                  </p>
                  <p className="text-[13px] text-ink-400">Saved {formatSavedAt(project.savedAt)}</p>
                </div>
                {pendingDelete === project.name ? (
                  <div className="flex flex-wrap items-center gap-2" role="group" aria-label={`Confirm delete of ${project.name}`}>
                    <span className="text-[13px] text-ink-200">Delete &ldquo;{project.name}&rdquo;? This cannot be undone.</span>
                    <button
                      type="button"
                      onClick={() => setPendingDelete(null)}
                      disabled={busy}
                      className="ui-target inline-flex h-9 items-center rounded-full border border-accent/15 bg-ink-850 px-3 text-[13px] text-ink-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => confirmDelete(project.name)}
                      disabled={busy}
                      className="ui-target inline-flex h-9 items-center rounded-full border border-accent-warm/50 bg-accent-warm/15 px-3 text-[13px] font-medium text-accent-warm focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
                    >
                      Delete
                    </button>
                  </div>
                ) : (
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => openSaved(project.name)}
                      disabled={busy}
                      aria-label={`Open ${project.name}`}
                      className="ui-target inline-flex h-9 items-center rounded-full border border-accent/30 bg-accent/10 px-3 text-[13px] text-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
                    >
                      Open
                    </button>
                    <button
                      type="button"
                      onClick={() => setPendingDelete(project.name)}
                      disabled={busy}
                      aria-label={`Delete ${project.name}`}
                      className="ui-target inline-flex h-9 items-center rounded-full border border-accent/15 bg-ink-850 px-3 text-[13px] text-ink-300 hover:border-accent-warm/50 hover:text-accent-warm focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
                    >
                      Delete
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        ) : null}
      </section>

      <section aria-labelledby={`${fileId}-heading`} className="mt-6 space-y-3">
        <h3 id={`${fileId}-heading`} className="text-[13px] font-medium text-ink-200">
          Open a file
        </h3>
        <p className="text-[13px] text-ink-400">
          Codoptic project files (.diagram.json), DSL text (.txt, .dsl), and Mermaid (.mmd, or a .md file with a mermaid block). Files up to 2 MB.
        </p>
        <label htmlFor={fileId} className="inline-flex h-9 cursor-pointer items-center rounded-full border border-accent/15 bg-ink-850 px-4 text-[13px] text-ink-200 hover:border-accent/45 focus-within:outline focus-within:outline-2 focus-within:outline-accent">
          Choose a file
        </label>
        <input
          id={fileId}
          ref={fileInput}
          type="file"
          accept=".json,.mmd,.mermaid,.md,.markdown,.txt,.dsl,application/json,text/plain,text/markdown"
          className="sr-only"
          disabled={busy}
          onChange={(e) => void onFileChosen(e.target.files?.[0])}
        />
        {busy ? <p className="text-[13px] text-ink-400">Working...</p> : null}
        {fileError ? (
          <p role="alert" className="text-[13px] text-accent-warm">
            {fileError}
          </p>
        ) : null}
        {notices ? (
          <div aria-label={`Notes on ${notices.source}`} role="region" className="rounded-lg border border-accent/15 p-3">
            <p className="text-[13px] text-ink-200">
              {notices.items.length === 0 ? `${notices.source} opened with no notes.` : `${notices.source} opened. Notes:`}
            </p>
            {notices.items.length > 0 ? (
              <ul className="mt-2 space-y-1">
                {notices.items.map((n, i) => (
                  <li key={`${n.line}-${i}`} className="text-[13px] text-ink-300">
                    <span className="text-ink-400">{n.line > 0 ? `Line ${n.line}` : 'Whole file'}: </span>
                    <span className="text-accent-cool">{NOTICE_KIND[n.kind]}</span>. {n.message}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
      </section>
    </>
  );
}

/** Positions are not carried over from another file: they would not match its nodes. */
function emptyOverrides(): Overrides {
  return { nodes: {}, groups: {}, edges: {} };
}
