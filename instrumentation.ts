/**
 * Runs once when the Next.js server starts (node runtime only). Runs that the previous server process left
 * running can never finish, so they are marked interrupted before any request is served. The approvals and job
 * records they left on disk are restored for the record.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { getCodeSpaceStore, markInterruptedRuns } = await import('@/lib/code-space/runtime/serverStore');
  // Which runs the records already show as ended, read before the records are changed. A run whose record says it finished may not have
  // written its last event yet (a Stop that raced the restart), so its log is left alone.
  const before = await getCodeSpaceStore().read();
  const ended = new Set(before.runs.filter((run) => run.status === 'completed' || run.status === 'failed' || run.status === 'cancelled').map((run) => run.id));
  const startedBefore = Date.now();
  const { INTERRUPTED_RUN_MESSAGE } = await import('@/lib/code-space/runtime/serverStore');
  await markInterruptedRuns(getCodeSpaceStore());
  // The event logs too, so a client that polls a log sees the run end, including runs the records no longer list (QA pass 3 X10).
  const { getEventStore } = await import('@/lib/code-space/runtime');
  await getEventStore().endUnfinishedRuns({ startedBefore, message: INTERRUPTED_RUN_MESSAGE, isFinished: (runId) => ended.has(runId) });
  // Approvals and job records the previous process left behind: restored for the record, never re-attached (audit E1, E2).
  const { restoreParkedApprovals } = await import('@/lib/code-space/runtime/pendingToolApproval');
  const { restoreBackgroundJobs } = await import('@/lib/code-space/runtime/backgroundJobs');
  restoreParkedApprovals();
  restoreBackgroundJobs();
  // Before anything below can start a run, so its first question is heard.
  const { startAlerts } = await import('@/lib/alerts/service');
  startAlerts();
  // Goals the previous process was working on go on by themselves.
  const { resumeGoals } = await import('@/lib/code-space/runtime/goalResume');
  await resumeGoals(startedBefore).catch((error: unknown) => console.error('[goal] resume failed', error));
  // Scheduled runs: what fell due while the server was off is caught up or marked missed, then one timer sleeps to the next due time.
  const { startScheduler } = await import('@/lib/code-space/runtime/schedules/scheduler');
  await startScheduler().catch((error: unknown) => console.error('[schedule] start failed', error));
}
