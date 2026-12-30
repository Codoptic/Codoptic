import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { CreateBody, badRequest } from '@/lib/costudio/api';
import { createProject, listProjects } from '@/lib/costudio/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Every film on this Mac, most recently changed first. */
export async function GET() {
  return Response.json({ films: await listProjects() });
}

/** Starts a film from one sentence. Nothing is made or spent yet. */
export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = CreateBody.safeParse(read.value ?? {});
  if (!parsed.success) return badRequest(parsed.error);
  const film = await createProject(parsed.data);
  return Response.json({ film }, { status: 201 });
}
