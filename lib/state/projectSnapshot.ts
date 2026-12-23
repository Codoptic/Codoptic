'use client';

import { PROJECT_FORMAT, type DiagramTypeName } from './projectSchema';
import type { ProjectFile } from './persistence';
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
