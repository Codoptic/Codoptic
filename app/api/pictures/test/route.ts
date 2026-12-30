import { z } from 'zod';
import { resolveProviderApiKey } from '@/lib/agent/providers/credentials';
import { describeTestPicture, runTestPicture } from '@/lib/media/testPicture';
import { readMediaSettings } from '@/lib/media/settings';
import { JobStore } from '@/lib/media/store';
import type { MediaProvider } from '@/lib/media/types';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { requestProblem } from '@/lib/security/requestProblem';
import { localEndpointFor, localRunner } from '@/lib/media/localSetup';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const Body = z.strictObject({
  /** Set only by the person, after they read the cost shown by the step before. */
  approve: z.boolean().optional(),
  /** The cost cap the person saw. Null for an unknown price they accepted. */
  approvedMaxUsd: z.number().nullable().optional(),
});

/** Without approve, says what the test will do and what it costs. With approve, makes one picture. */
export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value ?? {});
  if (!parsed.success) return Response.json({ error: requestProblem(parsed.error) }, { status: 400 });
  const settings = await readMediaSettings();
  const deps = {
    store: new JobStore(),
    keyOf: (provider: MediaProvider) => resolveProviderApiKey(provider),
    baseUrlOf: (provider: MediaProvider) => (provider === 'local' ? localEndpointFor(settings) : ''),
    ensureLocal: () => localRunner().acquire(),
    availability: { key: (provider: MediaProvider) => resolveProviderApiKey(provider), localEndpoint: localEndpointFor(settings) },
  };
  if (!parsed.data.approve) {
    const plan = describeTestPicture(deps.availability);
    return Response.json({ ready: plan.ready, message: plan.message, needsApproval: plan.route?.tier === 'paid', price: plan.route?.estimate.totalUsd ?? null });
  }
  const result = await runTestPicture({ ...deps, monthlyPaidCapUsd: settings.monthlyPaidCapUsd }, parsed.data.approvedMaxUsd !== undefined ? { maxUsd: parsed.data.approvedMaxUsd } : undefined);
  if (!result.ok) return Response.json({ ok: false, message: result.message }, { status: 400 });
  const job = result.job;
  return Response.json({ ok: job.status === 'done', message: job.status === 'done' ? 'The test picture was made and saved.' : job.error ?? job.progress, status: job.status });
}
