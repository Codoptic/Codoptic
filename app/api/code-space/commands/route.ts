import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { guardPath } from '@/lib/security/pathGuard';
import { toPublicError } from '@/lib/code-space/runtime/publicErrors';
import { InstructionLoader } from '@/lib/code-space/runtime/instructionLoader';
import { listCommandsForRun, userCommandsRoot } from '@/lib/code-space/runtime/customCommands';
import { resolveRunSkills } from '@/lib/code-space/runtime/skillLoader';
import { listSkillCatalog } from '@/lib/code-space/runtime/skills';

export const runtime = 'nodejs';

const Body = z.object({ rootPath: z.string().min(1) });

/**
 * The custom slash commands a picker can offer for a project: names, hints and where each came from, never the prompt
 * text. A repository's commands are listed only once the user has trusted the workspace.
 */
export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const json = read.value ?? {};
  const parsed = Body.safeParse(json);
  if (!parsed.success) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  const guarded = guardPath(parsed.data.rootPath);
  if (!guarded.ok) return NextResponse.json({ error: guarded.reason ?? 'Invalid repository path' }, { status: 400 });
  try {
    const loaded = await new InstructionLoader().loadProjectInstructions(guarded.resolved);
    const projectTrusted = loaded.some((item) => item.trusted === true);
    const skills = listSkillCatalog('code', await resolveRunSkills(guarded.resolved, loaded)).map((entry) => ({ id: entry.id, description: entry.description, origin: entry.origin ?? ('builtin' as const), argumentHint: entry.argumentHint, modelOnly: entry.modelOnly }));
    const commands = await listCommandsForRun({ projectRoot: guarded.resolved, projectTrusted, userRoot: userCommandsRoot(), skills });
    return NextResponse.json({ commands, projectTrusted });
  } catch (error) {
    return NextResponse.json({ error: toPublicError(error, 'Could not list the commands.').message }, { status: 500 });
  }
}
