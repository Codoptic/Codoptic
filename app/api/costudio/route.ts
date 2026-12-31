import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { CreateBody, badRequest } from '@/lib/costudio/api';
import { addDefaultBed } from '@/lib/costudio/bed';
import { createProject, listProjects, listTrash, readProject } from '@/lib/costudio/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Every film on this Mac, most recently changed first. With ?trash=1, the films in the trash. */
export async function GET(req?: Request) {
  const trashed = req ? new URL(req.url).searchParams.get('trash') === '1' : false;
  return Response.json({ films: trashed ? await listTrash() : await listProjects() });
}

/** Starts a film from one sentence. Nothing is made or spent yet. */
export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = CreateBody.safeParse(read.value ?? {});
  if (!parsed.success) return badRequest(parsed.error);
  const made = await createProject(parsed.data);
  // A new film gets a composed bed, unless the words say no music.
  await addDefaultBed(made.id, `${parsed.data.idea} ${parsed.data.purpose ?? ''}`).catch(() => null);
  const film = (await readProject(made.id)) ?? made;
  return Response.json({ film }, { status: 201 });
}
