/**
 * Runs once when the Next.js server starts (node runtime only). Runs that the previous server process left
 * running can never finish, so they are marked interrupted before any request is served.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { getCodeSpaceStore, markInterruptedRuns } = await import('@/lib/code-space/runtime/serverStore');
  await markInterruptedRuns(getCodeSpaceStore());
}
