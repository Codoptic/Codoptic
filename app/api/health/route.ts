import { runHealthChecks } from '@/lib/health';

export const runtime = 'nodejs';

/**
 * Runs every health check. POST, because the provider checks send real one-token requests. The proxy guards this
 * route like every other API route: same-origin only, and the per-launch token.
 */
export async function POST() {
  try {
    return Response.json(await runHealthChecks());
  } catch {
    return Response.json({ error: 'The health checks could not run. Restart Codoptic and try again.' }, { status: 500 });
  }
}
