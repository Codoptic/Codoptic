import type { ProjectRecord, RunRecord } from '@/lib/code-space/domain';

/**
 * The project root the server knows for a run, from the project record (audit H2). An approval must act on this
 * root, never on a root the model supplied in the call's input.
 */
export function projectRootForRun(data: { runs: RunRecord[]; projects: ProjectRecord[] }, runId: string): string | null {
  const run = data.runs.find((entry) => entry.id === runId);
  if (!run) return null;
  const project = data.projects.find((entry) => entry.id === run.projectId);
  return project?.rootPath || null;
}
