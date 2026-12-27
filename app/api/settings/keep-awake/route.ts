import { z } from 'zod';
import { AWAKE_MODES, awakeMode, isAwakeHeld, setAwakeMode } from '@/lib/power/keepAwake';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const Body = z.strictObject({ mode: z.enum(AWAKE_MODES) });

export async function GET() {
  return Response.json({ mode: awakeMode(), holding: isAwakeHeld() });
}

export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.decision);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return Response.json({ error: 'Choose always, mains or off.' }, { status: 400 });
  setAwakeMode(parsed.data.mode);
  return Response.json({ mode: awakeMode(), holding: isAwakeHeld() });
}
