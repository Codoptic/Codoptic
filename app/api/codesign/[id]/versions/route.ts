import { VersionBody, badRequest } from '@/lib/codesign/api';
import { createVersion, listVersions } from '@/lib/codesign/store';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: Request, { params }: Params) {
  const { id } = await params;
  return Response.json({ versions: await listVersions(id) });
}

/** Names the design as it is now. */
export async function POST(req: Request, { params }: Params) {
  const { id } = await params;
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = VersionBody.safeParse(read.value ?? {});
  if (!parsed.success) return badRequest(parsed.error);
  const version = await createVersion(id, parsed.data.name ?? '', 'person');
  return version ? Response.json({ version }, { status: 201 }) : Response.json({ error: 'There is no such design.' }, { status: 404 });
}
