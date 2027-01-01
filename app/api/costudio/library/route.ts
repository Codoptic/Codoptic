import { z } from 'zod';
import { listLibrary, removeFromLibrary, renameInLibrary, saveToLibrary, MAX_LIBRARY_ENTRIES, MAX_LIBRARY_PICTURE } from '@/lib/costudio/library';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const SaveBody = z.object({
  kind: z.enum(['person', 'place', 'look']),
  name: z.string().min(1).max(60),
  look: z.string().max(400),
  /** A picture as base64, optional. Its decoded size is limited below. */
  picture: z.string().max(Math.ceil((MAX_LIBRARY_PICTURE * 4) / 3) + 8).optional(),
});

/** The library: people, places and looks that films reuse. */
export async function GET() {
  const entries = await listLibrary();
  return Response.json({ entries, limit: MAX_LIBRARY_ENTRIES });
}

/** Saves one entry. A picture of a realistic real person is refused by the same rule as a film's. */
export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.phoneMedia);
  if (!read.ok) return read.response;
  const parsed = SaveBody.safeParse(read.value);
  if (!parsed.success) return Response.json({ error: 'The request is not in the right form.', issues: parsed.error.issues.map((i) => i.path.join('.') + ': ' + i.message) }, { status: 400 });
  const { picture, ...rest } = parsed.data;
  let bytes: Uint8Array | undefined;
  if (picture) {
    bytes = new Uint8Array(Buffer.from(picture, 'base64'));
    if (bytes.length === 0 || bytes.length > MAX_LIBRARY_PICTURE) {
      return Response.json({ ok: false, error: `A library picture must be between 1 byte and ${Math.round(MAX_LIBRARY_PICTURE / (1024 * 1024))} MB.` }, { status: 413 });
    }
  }
  const result = await saveToLibrary({ ...rest, picture: bytes });
  if (!result.ok) return Response.json(result, { status: result.error.startsWith('The library holds') ? 409 : 422 });
  return Response.json(result, { status: 201 });
}

/** Removes one entry. The picture stays while any other entry or film uses it. */
export async function DELETE(req: Request) {
  const id = new URL(req.url).searchParams.get('id') ?? '';
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return Response.json({ error: 'A library entry id is letters, digits, - or _.' }, { status: 400 });
  const result = await removeFromLibrary(id);
  // A refused id (not an entry's form) is not found; an id that is well formed but absent is removed: false, not an error.
  return Response.json(result, { status: result.ok ? 200 : 404 });
}

/** Renames one entry. A name the rule refuses (a real, named person in a realistic picture) is refused here too. */
export async function PATCH(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = z.object({ id: z.string().min(1).max(64), name: z.string().min(1).max(60) }).strict().safeParse(read.value);
  if (!parsed.success) return Response.json({ error: 'The request is not in the right form.' }, { status: 400 });
  const result = await renameInLibrary(parsed.data.id, parsed.data.name);
  if (result.ok) return Response.json(result);
  return Response.json(result, { status: result.error.startsWith('There is no such') ? 404 : 422 });
}
