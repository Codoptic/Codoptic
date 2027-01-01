/** The folder's instruction files, as the trust question shows them, and the press that trusts that exact set (V1-E7 point 2). */
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { folderTrustView, grantFolderTrust } from '@/lib/code-space/runtime/folderTrust';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { guardPath } from '@/lib/security/pathGuard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const Trust = z.object({ root: z.string().trim().min(1).max(1_000), instructionHash: z.string().regex(/^[a-f0-9]{16,128}$/) }).strict();

function rootOf(root: string): { root: string } | { error: Response } {
  const guarded = guardPath(root);
  if (!guarded.ok) return { error: NextResponse.json({ error: guarded.reason ?? 'Invalid project path' }, { status: 400 }) };
  return { root: guarded.resolved };
}

export async function GET(req: Request) {
  const located = rootOf(new URL(req.url).searchParams.get('root') ?? '');
  if ('error' in located) return located.error;
  return NextResponse.json(await folderTrustView(located.root));
}

/** The press. It needs the page's approval authority (a write that is not on the token-only list), as the trust card does. */
export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.content);
  if (!read.ok) return read.response;
  const parsed = Trust.safeParse(read.value);
  if (!parsed.success) return NextResponse.json({ error: 'Trust needs the folder and the set of files you looked at.' }, { status: 400 });
  const located = rootOf(parsed.data.root);
  if ('error' in located) return located.error;
  const granted = await grantFolderTrust(located.root, parsed.data.instructionHash);
  if (!granted.ok) return NextResponse.json({ error: granted.reason }, { status: 409 });
  return NextResponse.json({ trusted: true });
}
