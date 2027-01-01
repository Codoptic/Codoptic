import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { notFound } from '@/lib/codesign/api';
import { readChat, readDesign, writeChat, type StoredChat } from '@/lib/codesign/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

const KEPT_LINES = 80;
const KEPT_HISTORY = 40;
const TEXT_MAX = 20_000;
const SAVE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const KINDS = new Set(['user', 'assistant', 'tool', 'notice']);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A saved line is one the chat can show: a known kind, with text of a sane length when it has text. */
function validLine(l: unknown): boolean {
  if (!isObj(l) || typeof l.kind !== 'string' || !KINDS.has(l.kind)) return false;
  return l.text === undefined || (typeof l.text === 'string' && l.text.length <= TEXT_MAX);
}

/** A saved history message: a user or assistant role with text. */
function validMessage(h: unknown): h is { role: 'user' | 'assistant'; content: string } {
  return isObj(h) && (h.role === 'user' || h.role === 'assistant') && typeof h.content === 'string' && h.content.length <= TEXT_MAX;
}

/** The last lines and messages of a conversation, checked; null when the shape is not a conversation. */
function validChat(value: unknown): StoredChat | null {
  if (!isObj(value) || !Array.isArray(value.lines) || !Array.isArray(value.history)) return null;
  return {
    lines: value.lines.slice(-KEPT_LINES).filter(validLine),
    history: value.history.slice(-KEPT_HISTORY).filter(validMessage),
  };
}

/** The saved conversation of one design, or an empty one. */
export async function GET(_req: Request, { params }: Params) {
  const { id } = await params;
  if (!(await readDesign(id))) return notFound();
  const chat = await readChat(id);
  return Response.json({ chat: chat ?? { lines: [], history: [] } });
}

/** Saves the conversation of one design. `basedOn` is the revision the page last had: an older one is refused with the newer chat (409). */
export async function PUT(req: Request, { params }: Params) {
  const { id } = await params;
  const read = await readJsonBody(req, BODY_LIMITS.content);
  if (!read.ok) return read.response;
  const body = isObj(read.value) ? read.value : {};
  const chat = validChat(body.chat);
  if (!chat) return Response.json({ error: 'The conversation is not in a form this design can keep.' }, { status: 400 });
  const basedOn = typeof body.basedOn === 'number' && Number.isInteger(body.basedOn) && body.basedOn >= 0 ? body.basedOn : 0;
  // The page's id for this save, so a page that lost the answer can find its save. Optional; a string of 1 to 64 safe characters.
  if (body.saveId !== undefined && body.saveId !== null && (typeof body.saveId !== 'string' || !SAVE_ID.test(body.saveId))) {
    return Response.json({ error: 'The save id is not in a form this design keeps.' }, { status: 400 });
  }
  const saveId = typeof body.saveId === 'string' ? body.saveId : null;
  const result = await writeChat(id, chat, basedOn, saveId);
  if (!result) return notFound();
  if (!result.ok) return Response.json({ error: 'A newer conversation is saved.', chat: result.current }, { status: 409 });
  return Response.json({ ok: true, revision: result.revision });
}
