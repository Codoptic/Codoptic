import { z } from 'zod';
import { searchSettingsView, setDuckDuckGoEnabled } from '@/lib/search/store';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';

const Body = z.object({ duckduckgo: z.boolean() }).strict();

/** Where each provider's keys come from, and the DuckDuckGo switch. A key is never returned. */
export async function GET() {
  return Response.json(await searchSettingsView());
}

export async function PUT(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return Response.json({ error: 'Turn DuckDuckGo on or off.' }, { status: 400 });
  await setDuckDuckGoEnabled(parsed.data.duckduckgo);
  return Response.json(await searchSettingsView());
}
