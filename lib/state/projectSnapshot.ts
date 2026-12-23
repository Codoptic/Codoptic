'use client';

import { PROJECT_FORMAT, type DiagramTypeName } from './projectSchema';
import { loadProject, type ProjectFile } from './persistence';
import { listVersions, saveVersion, VERSION_LABEL_MAX } from './versionStore';
import { useDiagramStore, type Overrides, type Viewport } from './store';

/** The part of the editor that a project, a version or a file carries. */
export interface DiagramSnapshot {
  dsl: string;
  overrides: Overrides;
  diagramType: DiagramTypeName;
}

export function currentSnapshot(): DiagramSnapshot {
  const s = useDiagramStore.getState();
  return { dsl: s.dslText, overrides: s.overrides, diagramType: s.diagramType };
}

export function currentViewport(): Viewport {
  return useDiagramStore.getState().viewport;
}

/** Puts a snapshot into the editor. Text goes through setDsl so the draft autosave and project list stay in step. */
export function applySnapshot(snapshot: DiagramSnapshot, viewport?: Viewport): void {
  const store = useDiagramStore.getState();
  store.setDsl(snapshot.dsl);
  useDiagramStore.setState({
    overrides: snapshot.overrides,
    diagramType: snapshot.diagramType,
    ...(viewport ? { viewport } : {}),
  });
}

/**
 * Puts another diagram into the editor. A generated project that is open is left first: the editor writes into the open
 * one, so the opened file would otherwise replace the generated diagram.
 */
export function openSnapshot(snapshot: DiagramSnapshot, viewport?: Viewport): void {
  if (useDiagramStore.getState().activeProjectId) {
    useDiagramStore.getState().setActiveProjectId(null);
    useDiagramStore.getState().setMultiLayer(null);
  }
  applySnapshot(snapshot, viewport);
}

/** Keeps what is in the editor as a version of its project before something else takes its place. True when nothing would be lost. */
export async function keepCurrent(projectName: string, why: string): Promise<boolean> {
  const current = currentSnapshot();
  if (!current.dsl.trim() || useDiagramStore.getState().activeProjectId) return true;
  try {
    const [saved, versions] = await Promise.all([loadProject(projectName), listVersions(projectName)]);
    const same = (other: { dsl: string; overrides: Overrides } | null | undefined) => other?.dsl === current.dsl && JSON.stringify(other.overrides) === JSON.stringify(current.overrides);
    if (!same(saved) && !same(versions[0])) await saveVersion({ projectName, label: why.slice(0, VERSION_LABEL_MAX), ...current });
    return true;
  } catch {
    return false;
  }
}

export function buildProjectFile(name: string, savedAt = Date.now()): ProjectFile {
  const snapshot = currentSnapshot();
  return {
    format: PROJECT_FORMAT,
    name,
    dsl: snapshot.dsl,
    overrides: snapshot.overrides,
    viewport: currentViewport(),
    diagramType: snapshot.diagramType,
    savedAt,
  };
}
