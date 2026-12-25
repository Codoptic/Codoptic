'use client';

import { readStoredProjects } from '@/lib/state/projectStorage';
import type { SavedDiagramRef } from './diagramMentions';

/** The diagrams saved in this browser, in the form the `@` picker and the request builder use. */
export function readSavedDiagramRefs(): SavedDiagramRef[] {
  return readStoredProjects().map((project) => ({
    id: project.id,
    name: project.name,
    dsl: project.dsl,
    sourceRoot: project.source?.root ?? null,
  }));
}
