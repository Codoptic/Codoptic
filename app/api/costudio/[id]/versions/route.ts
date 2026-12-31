import { VersionBody, badRequest, notFound } from '@/lib/costudio/api';
import { PROJECT_ID, createVersion, listVersions, readProject } from '@/lib/costudio/store';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The named versions of a film, oldest first. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!PROJECT_ID.test(id)) return notFound();
  return Response.json({ versions: await listVersions(id) });
}

/** Keeps the film as it is now under a name. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!PROJECT_ID.test(id) || !(await readProject(id))) return notFound();
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = VersionBody.safeParse(read.value ?? {});
  if (!parsed.success) return badRequest(parsed.error);
  const version = await createVersion(id, parsed.data.name);
  return Response.json({ version }, { status: 201 });
}
