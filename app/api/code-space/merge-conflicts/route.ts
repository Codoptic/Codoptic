import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { runScreen, type ScreenRequest } from '@/lib/code-space/runtime/mergeConflictScreen';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { guardPath } from '@/lib/security/pathGuard';
import { requestProblem } from '@/lib/security/requestProblem';

export const runtime = 'nodejs';

/**
 * The conflict screen: the conflicted files of an open merge, rebase or pull in the project folder, or of a conversation's copy
 * whose merge was held open. Each action is one request, so the Mac and the phone do the same thing.
 */
const Choice = z.union([
  z.object({ pick: z.literal('ours') }).strict(),
  z.object({ pick: z.literal('theirs') }).strict(),
  z.object({ pick: z.literal('both') }).strict(),
  z.object({ pick: z.literal('manual'), text: z.string().max(1_000_000) }).strict(),
]);
/** An empty slot is a conflict not picked yet. The browser sends it as null, which JSON cannot hold as undefined. */
const Pick = Choice.nullish().transform((choice) => choice ?? undefined);

const Body = z.object({
  projectRoot: z.string().min(1).max(4_096).refine((value) => path.isAbsolute(value), { message: 'The project path must be absolute.' }),
  target: z.union([z.object({ kind: z.literal('folder') }).strict(), z.object({ kind: z.literal('copy'), sessionId: z.string().trim().min(1).max(200) }).strict()]),
  request: z.union([
    z.object({ action: z.literal('state') }).strict(),
    z.object({ action: z.literal('preview'), path: z.string().min(1).max(1_000), choices: z.array(Pick).max(500) }).strict(),
    z.object({
      action: z.literal('save'),
      path: z.string().min(1).max(1_000),
      hash: z.string().regex(/^[0-9a-f]{64}$/),
      how: z.union([
        z.object({ kind: z.literal('choices'), choices: z.array(Pick).max(500) }).strict(),
        z.object({ kind: z.literal('whole'), side: z.enum(['ours', 'theirs']) }).strict(),
        z.object({ kind: z.literal('deleted'), keep: z.boolean() }).strict(),
      ]),
    }).strict(),
    z.object({ action: z.literal('cancel') }).strict(),
    z.object({ action: z.literal('continue') }).strict(),
    z.object({ action: z.literal('agent') }).strict(),
  ]),
}).strict();

export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.content);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return Response.json({ error: requestProblem(parsed.error) }, { status: 400 });
  const guarded = guardPath(parsed.data.projectRoot);
  const isFolder = guarded.ok && (await fs.stat(guarded.resolved).then((info) => info.isDirectory(), () => false));
  if (!guarded.ok || !isFolder) return Response.json({ error: 'That project folder does not exist on this Mac.' }, { status: 400 });
  const reply = await runScreen(guarded.resolved, parsed.data.target, parsed.data.request as ScreenRequest);
  return Response.json(reply, { status: reply.ok ? 200 : 409 });
}
