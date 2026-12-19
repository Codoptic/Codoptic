/**
 * Runs once when the Next.js server starts (node runtime only). Runs that the previous server process left
 * running can never finish, so they are marked interrupted before any request is served. The approvals and job
 * records they left on disk are restored for the record.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { getCodeSpaceStore, markInterruptedRuns } = await import('@/lib/code-space/runtime/serverStore');
  await markInterruptedRuns(getCodeSpaceStore());
  // Approvals and job records the previous process left behind: restored for the record, never re-attached (audit E1, E2).
  const { restoreParkedApprovals } = await import('@/lib/code-space/runtime/pendingToolApproval');
  const { restoreBackgroundJobs } = await import('@/lib/code-space/runtime/backgroundJobs');
  restoreParkedApprovals();
  restoreBackgroundJobs();
}
