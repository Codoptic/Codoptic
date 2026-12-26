import { z } from 'zod';
import { addSearchKey, OWN_SEARCH_PROVIDERS, removeSearchKey, searchSettingsView } from '@/lib/search/store';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';

const provider = z.enum(OWN_SEARCH_PROVIDERS);
const Add = z.object({ provider, key: z.string().min(1).max(500).regex(/^[^\r\n]*$/) }).strict();
const Remove = z.object({ provider, index: z.number().int().min(0).max(100) }).strict();

/** Adds a key. The key is written to the Codoptic state folder and never sent back. */
export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Add.safeParse(read.value);
  if (!parsed.success) return Response.json({ error: 'Choose a provider and paste the key.' }, { status: 400 });
  const added = await addSearchKey(parsed.data.provider, parsed.data.key);
  if (!added) return Response.json({ error: 'That key is empty, has spaces, or is already added.' }, { status: 400 });
  return Response.json(await searchSettingsView());
}

/** Removes a key added here. Keys from .env.local are removed there, not here. */
export async function DELETE(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Remove.safeParse(read.value);
  if (!parsed.success) return Response.json({ error: 'Choose a key to remove.' }, { status: 400 });
  const removed = await removeSearchKey(parsed.data.provider, parsed.data.index);
  if (!removed) return Response.json({ error: 'That key is no longer there.' }, { status: 404 });
  return Response.json(await searchSettingsView());
}
