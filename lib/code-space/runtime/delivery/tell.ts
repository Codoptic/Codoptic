/**
 * One item in Needs you, on the run the item is about. The alert service decides how it reaches the person (the app, or the
 * phone when it is set up). Loaded on demand, so tests and the loop do not start the alert service.
 */
export async function alertPersonAbout(runId: string, text: string): Promise<void> {
  if (!runId) return;
  const { alertPerson } = await import('@/lib/alerts/service');
  await alertPerson(runId, text);
}
