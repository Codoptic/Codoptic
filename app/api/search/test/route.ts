import { z } from 'zod';
import { testSearchProvider } from '@/lib/search/webSearch';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';

const Body = z.object({ provider: z.enum(['exa', 'tavily', 'brave', 'firecrawl', 'duckduckgo', 'searxng']) }).strict();

/** One real search through the named provider. The message never contains a key. */
export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return Response.json({ error: 'Choose a provider to test.' }, { status: 400 });
  try {
    return Response.json({ ok: true, message: await testSearchProvider(parsed.data.provider) });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'The test search failed.';
    return Response.json({ ok: false, error: message.slice(0, 300) }, { status: 502 });
  }
}
