import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { CreateBody, badRequest } from '@/lib/codesign/api';
import { createDesign, listDesigns } from '@/lib/codesign/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Every design on this Mac, most recently changed first. */
export async function GET() {
  return Response.json({ designs: await listDesigns() });
}

/** Creates an empty design, or one with a board of a kind (screen, slide, document, poster, social, free). */
export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = CreateBody.safeParse(read.value ?? {});
  if (!parsed.success) return badRequest(parsed.error);
  const design = await createDesign(parsed.data);
  return Response.json({ design }, { status: 201 });
}
