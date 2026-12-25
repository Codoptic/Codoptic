import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { toPublicError } from '@/lib/code-space/runtime/publicErrors';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { ProjectManager } from '@/lib/code-space/runtime';

export const runtime = 'nodejs';

const CreateProjectBody = z.object({
  name: z.string().min(1).max(200).regex(/^[^\p{Cc}]*$/u, 'A name cannot hold control characters.').optional(),
  rootPath: z.string().min(1),
  repoUrl: z.string().url().optional(),
  defaultBranch: z.string().optional(),
});

export async function GET() {
  const manager = new ProjectManager();
  return NextResponse.json({ projects: await manager.listProjects() });
}

export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.content);
  if (!read.ok) return read.response;
  const parsed = CreateProjectBody.safeParse(read.value ?? {});
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid request body', details: parsed.error.issues }, { status: 400 });
  }

  try {
    const project = await new ProjectManager().createProject(parsed.data);
    return NextResponse.json({ project }, { status: 201 });
  } catch (error) {
    return NextResponse.json({ error: toPublicError(error, 'The project could not be saved.').message }, { status: 400 });
  }
}

