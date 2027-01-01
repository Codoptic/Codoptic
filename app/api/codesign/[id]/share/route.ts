import { z } from 'zod';
import { notFound } from '@/lib/codesign/api';
import { readDesign } from '@/lib/codesign/store';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { remoteStatus } from '@/lib/remote/service';
import { refreshLink, shareDesign, stopLink } from '@/lib/share/owner';
import { deleteComment, endLinksForDesign, listLinks, ownerComments, revealKey, setCommentsOff } from '@/lib/share/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

/** Three things only: make a link, refresh its copy, or stop it. Every write here is under the approval check already. */
const ShareBody = z.discriminatedUnion('action', [
  z.object({ action: z.literal('create'), boards: z.array(z.string().min(1).max(64)).min(1).max(50), expiry: z.enum(['7d', '30d', 'never']), keep: z.array(z.string().min(1).max(200)).max(500).optional() }).strict(),
  z.object({ action: z.literal('update'), linkId: z.string().min(1).max(64), confirm: z.boolean().optional() }).strict(),
  z.object({ action: z.literal('keepText'), linkId: z.string().min(1).max(64), textKey: z.string().min(1).max(200) }).strict(),
  z.object({ action: z.literal('stop'), linkId: z.string().min(1).max(64) }).strict(),
  z.object({ action: z.literal('reveal'), linkId: z.string().min(1).max(64) }).strict(),
  z.object({ action: z.literal('deleteComment'), linkId: z.string().min(1).max(64), commentId: z.string().min(1).max(64) }).strict(),
  z.object({ action: z.literal('commentsOff'), linkId: z.string().min(1).max(64), off: z.boolean() }).strict(),
  z.object({ action: z.literal('endAll') }).strict(),
]);

/** What the panel needs: the links of this design, its boards and revision, and whether remote access is on. */
export async function GET(_req: Request, { params }: Params) {
  const { id } = await params;
  const design = await readDesign(id);
  if (!design) return notFound();
  const remote = await remoteStatus();
  return Response.json({
    design: { id, title: design.title, revision: design.revision, boards: design.boards.map((board) => ({ id: board.id, name: board.name, kind: board.kind })) },
    links: listLinks(id),
    comments: Object.fromEntries(listLinks(id).map((link) => [link.id, ownerComments(link.id)])),
    remote: { on: remote.enabled && remote.running, address: remote.address },
  });
}

export async function POST(req: Request, { params }: Params) {
  const { id } = await params;
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = ShareBody.safeParse(read.value);
  if (!parsed.success) return Response.json({ error: 'That request could not be read.' }, { status: 400 });
  const body = parsed.data;

  if (body.action === 'create') {
    const made = await shareDesign(id, body.boards, body.expiry, body.keep ?? []);
    if (!made.ok) return Response.json({ error: made.message }, { status: made.status });
    const remote = await remoteStatus();
    // The descriptions that say something the board does not show: listed before sharing (Piece A fills them in).
    return Response.json({ link: made.link, key: made.key, path: `/d/${made.link.id}#${made.key}`, leftOut: made.leftOut, removedTexts: made.removedTexts, notChecked: made.notChecked, notOnShow: made.notOnShow, kept: made.kept, descriptions: made.descriptions, remote: { on: remote.enabled && remote.running, address: remote.address } });
  }
  if (body.action === 'update' || body.action === 'keepText') {
    // Update asks first when the copy would leave out more than last time; the panel then sends it again with confirm.
    const done = await refreshLink(id, body.linkId, body.action === 'keepText' ? { keep: body.textKey } : { confirm: body.confirm });
    if (!done.ok) return Response.json({ error: done.message }, { status: done.status });
    return 'pending' in done ? Response.json({ pending: true, newlyLeftOut: done.newlyLeftOut }) : Response.json({ link: done.link });
  }
  if (body.action === 'endAll') {
    // The button stands in one design's panel, so it ends that design's links and no others.
    return Response.json({ ended: endLinksForDesign(id) });
  }
  if (body.action === 'commentsOff') {
    const ours = listLinks(id).some((link) => link.id === body.linkId);
    return ours && setCommentsOff(body.linkId, body.off) ? Response.json({ ok: true }) : Response.json({ error: 'That link is not open.' }, { status: 404 });
  }
  if (body.action === 'deleteComment') {
    const gone = listLinks(id).some((link) => link.id === body.linkId) && deleteComment(body.linkId, body.commentId);
    return gone ? Response.json({ ok: true }) : Response.json({ error: 'That comment is not here.' }, { status: 404 });
  }
  if (body.action === 'reveal') {
    // Under the approval cookie (POST). The key is not in a list answer or a log; this is the only place it leaves the store.
    const key = revealKey(id, body.linkId);
    return key ? Response.json({ key, path: `/d/${body.linkId}#${key}` }) : Response.json({ error: 'That link is not open.' }, { status: 404 });
  }
  return stopLink(id, body.linkId) ? Response.json({ ok: true }) : Response.json({ error: 'That link is not open.' }, { status: 404 });
}
