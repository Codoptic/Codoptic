import { z } from 'zod';
import { projectOf } from '@/lib/remote/actions';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { runScreen, type ScreenRequest } from '@/lib/code-space/runtime/mergeConflictScreen';
import { readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The conflict screen on the phone: the project folder's open merge, rebase or pull, or a conversation's copy merge. */
const BODY_BYTES = 2 * 1024 * 1024;
const Choice = z.union([
  z.object({ pick: z.literal('ours') }).strict(),
  z.object({ pick: z.literal('theirs') }).strict(),
  z.object({ pick: z.literal('both') }).strict(),
  z.object({ pick: z.literal('manual'), text: z.string().max(1_000_000) }).strict(),
]);
/** An empty slot is a conflict not picked yet. The browser sends it as null, which JSON cannot hold as undefined. */
const Pick = Choice.nullish().transform((choice) => choice ?? undefined);
const Body = z.object({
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

async function answer(root: string, target: unknown, request: unknown) {
  const reply = await runScreen(root, target as z.infer<typeof Body>['target'], request as ScreenRequest);
  return Response.json(reply, { status: reply.ok ? 200 : 409 });
}

/** The folder's open merge, read as the phone's screen opens. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!phoneCaller(req)) return notThePhone();
  const project = await projectOf(decodeURIComponent((await params).id));
  if (!project) return Response.json({ ok: false, reason: 'That project is no longer on this Mac.' }, { status: 404 });
  return answer(project.root, { kind: 'folder' }, { action: 'state' });
}

/** One conflict action. A save sends the hash the phone was shown; a changed file comes back reloaded. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!phoneCaller(req)) return notThePhone();
  const project = await projectOf(decodeURIComponent((await params).id));
  if (!project) return Response.json({ ok: false, reason: 'That project is no longer on this Mac.' }, { status: 404 });
  const read = await readJsonBody(req, BODY_BYTES);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return Response.json({ ok: false, reason: 'That conflict action is not valid.' }, { status: 400 });
  return answer(project.root, parsed.data.target, parsed.data.request);
}
