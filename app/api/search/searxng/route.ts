import { z } from 'zod';
import { checkSearxngAddress, managedStatus, SearxngError, SEARXNG_IMAGE_MB, startManaged, stopManaged } from '@/lib/search/searxng';
import { SEARXNG_ADDRESS_MAX } from '@/lib/search/limits';
import { readSearxngSettings, setSearxngSettings } from '@/lib/search/store';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';

const Action = z.object({ action: z.enum(['start', 'stop']), download: z.boolean().optional() }).strict();
const Address = z.object({ address: z.string().max(SEARXNG_ADDRESS_MAX) }).strict();

/** The managed container's state and the typed address. Nothing here is a secret. */
async function view(extra: Record<string, unknown> = {}) {
  const settings = await readSearxngSettings();
  return { status: await managedStatus(), enabled: settings.enabled, address: settings.address, imageMb: SEARXNG_IMAGE_MB, ...extra };
}

export async function GET() {
  return Response.json(await view());
}

/** Start or stop the managed instance. An image is downloaded only when the person's button sends download: true. */
export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Action.safeParse(read.value);
  if (!parsed.success) return Response.json({ error: 'Choose start or stop.' }, { status: 400 });
  try {
    if (parsed.data.action === 'stop') {
      await stopManaged();
      await setSearxngSettings({ enabled: false });
      return Response.json(await view());
    }
    const started = await startManaged({ download: parsed.data.download === true });
    if (started.needsDownload) return Response.json(await view({ needsDownload: true }));
    await setSearxngSettings({ enabled: true });
    return Response.json(await view());
  } catch (err) {
    const message = err instanceof SearxngError ? err.message : 'SearXNG could not be changed. Try again.';
    return Response.json({ error: message }, { status: 502 });
  }
}

/** Saves the address for searches elsewhere. An empty address clears it. Only http and https are accepted. */
export async function PUT(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Address.safeParse(read.value);
  if (!parsed.success) return Response.json({ error: 'Type an address, or leave it empty.' }, { status: 400 });
  try {
    const address = parsed.data.address.trim() ? checkSearxngAddress(parsed.data.address) : '';
    await setSearxngSettings({ address });
    return Response.json(await view());
  } catch (err) {
    const message = err instanceof SearxngError ? err.message : 'That address is not valid.';
    return Response.json({ error: message }, { status: 400 });
  }
}
