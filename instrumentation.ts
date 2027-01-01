/**
 * Runs once when the Next.js server starts (node runtime only). Runs that the previous server process left
 * running can never finish, so they are marked interrupted before any request is served. The approvals and job
 * records they left on disk are restored for the record.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  // Looking at a project must not lock its git index: an agent's own `git add` at that moment failed with "index.lock: File exists".
  process.env.GIT_OPTIONAL_LOCKS ??= '0';
  (await import('@/lib/code-space/runtime/macSleep')).watchForSleep();
  // A shutdown stops the process groups this server started, so no command or job outlives it unnoticed.
  (await import('@/lib/code-space/runtime/processGroups')).installShutdownCleanup();
  // Runs that recorded their own ending may not have written their last event yet (a Stop that raced the restart), so their logs are left alone.
  const { endedByItself, listRunRecords } = await import('@/lib/code-space/runtime/runIndex');
  const ended = new Set((await listRunRecords(() => false, Number.POSITIVE_INFINITY)).filter(endedByItself).map((run) => run.runId));
  const startedBefore = Date.now();
  // The event logs, so a client that polls a log sees the run end, including runs the records no longer list (QA pass 3 X10).
  const { INTERRUPTED_RUN_MESSAGE } = await import('@/lib/code-space/runtime/runIndex');
  const { getEventStore } = await import('@/lib/code-space/runtime');
  await getEventStore().endUnfinishedRuns({ startedBefore, message: INTERRUPTED_RUN_MESSAGE, isFinished: (runId) => ended.has(runId) });
  // Approvals and job records the previous process left behind: restored for the record, never re-attached (audit E1, E2).
  const { restoreParkedApprovals } = await import('@/lib/code-space/runtime/pendingToolApproval');
  const { restoreBackgroundJobs } = await import('@/lib/code-space/runtime/backgroundJobs');
  // Another agent's program left working by a Codoptic that crashed is stopped before anything starts.
  const { stopLeftoverPrograms } = await import('@/lib/agents/outside/leftovers');
  await stopLeftoverPrograms().catch((error: unknown) => console.error('[outside] leftover check failed', error));
  // Codesign versions older than 30 days are removed at start-up (never while a job runs).
  await (await import('@/lib/codesign/variants/retention')).sweepOldVersions().catch((error: unknown) => console.error('[codesign] old versions were not removed', error));
  restoreParkedApprovals();
  restoreBackgroundJobs();
  // The person's browsers connect here, if they set any up.
  const { startBridge } = await import('@/lib/browser-bridge/bridge');
  const { extensionVersion, readBrowserSettings, refreshIfSetUp } = await import('@/lib/browser-bridge/install');
  await (async () => {
    refreshIfSetUp();
    await startBridge(extensionVersion(), (browser) => readBrowserSettings().connected.includes(browser));
  })().catch((error: unknown) => console.error('[browsers] the browser link did not start', error));
  // Before anything below can start a run, so its first question is heard.
  const { resumeAnswers, startAlerts } = await import('@/lib/alerts/service');
  startAlerts();
  // The usage record is filled once from the runs and logs the earlier versions kept (background, then recorded as done).
  const { startUsageBackfill } = await import('@/lib/analytics/backfill');
  startUsageBackfill();
  await resumeAnswers().catch((error: unknown) => console.error('[alerts] waiting answers were not restored', error));
  // Phone access, when it is on.
  const { startRemote } = await import('@/lib/remote/service');
  await startRemote().catch((error: unknown) => console.error('[phone] phone access did not start', error));
  // The person's own FreeRouter, when its address is on this Mac.
  const { startLocalFreeRouter } = await import('@/lib/agent/freerouter/localServer');
  await startLocalFreeRouter().catch((error: unknown) => console.error('[freerouter] not started', error));
  // Goals the previous process was working on go on by themselves.
  const { resumeGoals } = await import('@/lib/code-space/runtime/goalResume');
  await resumeGoals(startedBefore).catch((error: unknown) => console.error('[goal] resume failed', error));
  // Research the restart cut off goes on by itself, from the questions that finished.
  const { resumeAfterRestart } = await import('@/lib/research/runs');
  const { sessionFor } = await import('@/lib/research/session');
  const { liveSearchAndRead, modelFromSession } = await import('@/lib/research/model');
  await resumeAfterRestart(async (record) => {
    const session = await sessionFor(record);
    return session.ok ? { model: modelFromSession(session.session), ...liveSearchAndRead() } : null;
  }).catch((error: unknown) => console.error('[research] not carried on', error));
  // Conversations that wait for a time or an event: a wait that fell due meanwhile wakes at once.
  const { startWakes } = await import('@/lib/code-space/runtime/wakes/dispatcher');
  await startWakes().catch((error: unknown) => console.error('[wake] waits were not restored', error));
  // Scheduled runs: what fell due while the server was off is caught up or marked missed, then one timer sleeps to the next due time.
  const { startScheduler } = await import('@/lib/code-space/runtime/schedules/scheduler');
  await startScheduler().catch((error: unknown) => console.error('[schedule] start failed', error));
  // Start work from issues: each project switched on is looked at every few minutes; the ledger on disk keeps restarts from starting twice.
  const { startDelivery } = await import('@/lib/code-space/runtime/delivery/loop');
  const { realLoopDeps } = await import('@/lib/code-space/runtime/delivery/production');
  startDelivery(realLoopDeps());
  // Tic's brief, check-ins and routines: what fell due while the server was off runs once or is marked missed.
  const { startTic } = await import('@/lib/tic/service');
  await startTic().catch((error: unknown) => console.error('[tic] start failed', error));
  // The ask box's helper connects here: listen now, and start the helper if it is not running. Does nothing when the box is off.
  const { resumeAskKeyAtBoot } = await import('@/lib/ask-key/runtime');
  resumeAskKeyAtBoot();
  // Tic always on: the login start is refreshed with this node and folder, and the wake hold resumes when it is on.
  const { resumeAlwaysOnAtBoot } = await import('@/lib/power/alwaysOn');
  resumeAlwaysOnAtBoot();
}
