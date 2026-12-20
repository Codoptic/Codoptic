import path from 'node:path';
import type { ProjectRecord } from '@/lib/code-space/domain';
import { getEventStore } from '../eventStore';
import { getCodeSpaceStore } from '../serverStore';

/**
 * The project a run worked in, from the server's own records, never from the request.
 *
 * A run started from the browser has a run record. A run started by the headless client, or one whose record was never
 * written, does not, but every event it emitted names the project, so the event log is the second source. A checkpoint
 * record is the third. The project's root then comes from the project record.
 */
export async function projectForRun(runId: string): Promise<ProjectRecord | null> {
  const data = await getCodeSpaceStore().read();
  const find = (id: string | undefined) => (id ? data.projects.find((project) => project.id === id) ?? null : null);
  const fromRecord = find(data.runs.find((run) => run.id === runId)?.projectId);
  if (fromRecord) return fromRecord;
  let unregistered: ProjectRecord | null = null;
  try {
    const events = await getEventStore().list(runId);
    const fromEvents = find(events.find((event) => typeof event.projectId === 'string' && event.projectId)?.projectId);
    if (fromEvents) return fromEvents;
    // A run in a folder that was never registered (codoptic exec) has no project record, but the server wrote the folder into
    // the event that said it had taken a snapshot. The caller still checks that this folder holds a snapshot for the run.
    const taken = events.find((event) => event.type === 'snapshot.created' && typeof (event.payload as { root?: unknown } | undefined)?.root === 'string');
    const root = (taken?.payload as { root?: string } | undefined)?.root;
    if (taken && root && path.isAbsolute(root)) {
      unregistered = { id: taken.projectId || path.basename(root), name: path.basename(root), rootPath: root, createdAt: taken.createdAt, updatedAt: taken.createdAt, settings: {} };
    }
  } catch {
    // No event log for this run.
  }
  return find(data.checkpoints.filter((checkpoint) => checkpoint.runId === runId).sort((a, b) => b.createdAt - a.createdAt)[0]?.projectId) ?? unregistered;
}
