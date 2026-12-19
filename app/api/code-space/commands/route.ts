import { NextResponse } from 'next/server';
import { z } from 'zod';
import { guardPath } from '@/lib/security/pathGuard';
import { toPublicError } from '@/lib/code-space/runtime/publicErrors';
import { InstructionLoader } from '@/lib/code-space/runtime/instructionLoader';
import { listCommandsForRun, userCommandsRoot } from '@/lib/code-space/runtime/customCommands';

export const runtime = 'nodejs';

const Body = z.object({ rootPath: z.string().min(1) });

/**
 * The custom slash commands a picker can offer for a project: names, hints and where each came from, never the prompt
 * text. A repository's commands are listed only once the user has trusted the workspace.
 */
export async function POST(req: Request) {
  const json = await req.json().catch(() => ({}));
  const parsed = Body.safeParse(json);
  if (!parsed.success) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  const guarded = guardPath(parsed.data.rootPath);
  if (!guarded.ok) return NextResponse.json({ error: guarded.reason ?? 'Invalid repository path' }, { status: 400 });
  try {
    const loaded = await new InstructionLoader().loadProjectInstructions(guarded.resolved);
    const projectTrusted = loaded.some((item) => item.trusted === true);
    const commands = await listCommandsForRun({ projectRoot: guarded.resolved, projectTrusted, userRoot: userCommandsRoot() });
    return NextResponse.json({ commands, projectTrusted });
  } catch (error) {
    return NextResponse.json({ error: toPublicError(error, 'Could not list the commands.').message }, { status: 500 });
  }
}
