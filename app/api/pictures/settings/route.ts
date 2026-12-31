import { z } from 'zod';
import { resolveProviderApiKey } from '@/lib/agent/providers/credentials';
import { paidSpentThisMonth } from '@/lib/media/cap';
import { readMediaSettings, saveMediaSettings } from '@/lib/media/settings';
import { JobStore } from '@/lib/media/store';
import { picturesView } from '@/lib/media/view';
import type { MediaProvider } from '@/lib/media/types';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { requestProblem } from '@/lib/security/requestProblem';
import { localEndpointFor } from '@/lib/media/localSetup';
import { LOCAL_ENDPOINT_MAX } from '@/lib/media/limits';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const Body = z.strictObject({
  localEndpoint: z.string().max(LOCAL_ENDPOINT_MAX).optional(),
  monthlyPaidCapUsd: z.number().nullable().optional(),
});

export async function GET() {
  const settings = await readMediaSettings();
  const spent = await paidSpentThisMonth(new JobStore());
  const avail = { key: (provider: MediaProvider) => resolveProviderApiKey(provider), localEndpoint: localEndpointFor(settings) };
  return Response.json(picturesView(avail, settings, spent));
}

/** Saves the local runner address (this Mac only) and the monthly cap for paid pictures. A null cap removes the cap. */
export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return Response.json({ error: requestProblem(parsed.error) }, { status: 400 });
  const current = await readMediaSettings();
  try {
    await saveMediaSettings({
      localEndpoint: parsed.data.localEndpoint !== undefined ? parsed.data.localEndpoint : current.localEndpoint ?? '',
      ...(parsed.data.monthlyPaidCapUsd === null ? {} : { monthlyPaidCapUsd: parsed.data.monthlyPaidCapUsd ?? current.monthlyPaidCapUsd }),
    });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : 'The settings could not be saved.' }, { status: 400 });
  }
  return GET();
}
