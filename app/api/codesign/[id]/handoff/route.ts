import { z } from 'zod';
import { notFound } from '@/lib/codesign/api';
import { sendPack, stagePack } from '@/lib/codesign/handoff/stage';
import { readDesign } from '@/lib/codesign/store';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const HandoffBody = z.object({
  /** The boards to hand off. All of them when omitted. */
  boards: z.array(z.string().max(64)).max(50).optional(),
  /** With a stamp and a project folder, the staged package is sent. Without them, a new package is staged and nothing is sent. */
  stamp: z.string().max(40).optional(),
  projectDir: z.string().max(1000).optional(),
}).strict();

type Params = { params: Promise<{ id: string }> };

/** Stages a hand-off for Code, or sends a staged one into a project folder the person named. Starts no coding run. */
export async function POST(req: Request, { params }: Params) {
  const { id } = await params;
  if (!(await readDesign(id))) return notFound();
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = HandoffBody.safeParse(read.value);
  if (!parsed.success) return Response.json({ error: 'The hand-off request is not in the expected form.' }, { status: 400 });
  const { boards, stamp, projectDir } = parsed.data;

  if (stamp || projectDir) {
    if (!stamp || !projectDir) return Response.json({ error: 'To send a hand-off, give both the hand-off and the project folder.' }, { status: 400 });
    const sent = await sendPack(id, stamp, projectDir);
    return 'error' in sent ? Response.json(sent, { status: 422 }) : Response.json(sent);
  }
  const staged = await stagePack(id, boards);
  return 'error' in staged ? Response.json(staged, { status: 422 }) : Response.json(staged);
}
