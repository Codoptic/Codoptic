import { runHealthChecks } from '@/lib/health';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Runs the Mac's health checks for the phone. POST, as on the Mac, because the provider checks send one short real request
 * each. Nothing is changed. The report carries no key, password, token or address.
 */
export async function POST(req: Request) {
  if (!phoneCaller(req)) return notThePhone();
  try {
    return Response.json(await runHealthChecks());
  } catch {
    return Response.json({ error: { message: 'The health checks could not run. Restart Codoptic and try again.' } }, { status: 500 });
  }
}
